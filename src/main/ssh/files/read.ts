// 파일 하나 읽기. 서버가 말하는 크기와 종류는 믿지 않고, 앱이 붙드는 양에는 늘 상한이 있다.
// 읽은 내용은 로그에도 이 PC의 파일에도 남기지 않는다
import type { LineEnding, OpenedFile } from '../../../shared/models/files'
import { fileChunkBytes, fileEndsBytes, fileReadMaxMs, fileReadParallel, fileReadParallelStart, fileReadQueueHighMs, fileReadQueueLowMs } from '../../config/serverFiles'
import { cksumInPieces } from './cksum'
import { attrsOf, FileError, whole } from './list'
import { SFTP_STATUS, SftpError, SftpOverdue, type Session } from './session'

export interface ReadLimits {
  /** 이 크기까지는 통째로 읽는다 */
  max: number
  /** 넘으면 앞뒤를 각각 이만큼 */
  ends: number
  chunk: number
  parallel: number
  /** 처음에 동시에 청하는 수 */
  start: number
  queueLowMs: number
  queueHighMs: number
  ms: number
}
export const readLimits = (maxBytes: number): ReadLimits => ({
  max: maxBytes,
  ends: fileEndsBytes,
  chunk: fileChunkBytes,
  parallel: fileReadParallel,
  start: fileReadParallelStart,
  queueLowMs: fileReadQueueLowMs,
  queueHighMs: fileReadQueueHighMs,
  ms: fileReadMaxMs
})

export interface ReadFile {
  file: Omit<OpenedFile, 'ticket'>
  /** 다음에 저장할 때 그사이 바뀌었는지 보는 것. 화면에는 보내지 않는다. cksum은 통째로 읽었을 때만 */
  snapshot: { size: number; modifiedAt: number; mode: number; cksum?: string }
}

const S_IFMT = 0o170000
const S_IFREG = 0o100000

export function failureOf(error: unknown): FileError {
  if (error instanceof FileError) return error
  if (error instanceof SftpOverdue) return new FileError('too-slow')
  const status = error instanceof SftpError ? error.status : undefined
  return new FileError(status === SFTP_STATUS.permissionDenied ? 'permission' : status === SFTP_STATUS.noSuchFile ? 'not-found' : 'failed')
}

/** FIFO, 장치, 소켓, 폴더는 읽지 않는다. 읽는 쪽이 멈추거나 끝이 없다 */
export function regular(raw: unknown): { size: number; mode: number; uid?: number; modifiedAt: number } {
  const attrs = attrsOf(raw)
  const mode = whole(attrs['mode'], 0xffff)
  if ((mode & S_IFMT) !== S_IFREG) throw new FileError('not-file')
  const uid = attrs['uid']
  return {
    mode,
    size: whole(attrs['size'], Number.MAX_SAFE_INTEGER),
    ...(typeof uid === 'number' && { uid: whole(uid, 0xffffffff) }),
    modifiedAt: whole(attrs['mtime'], 0xffffffff) * 1000
  }
}

interface Reading {
  session: Session
  handle: Buffer
  limits: ReadLimits
  signal: AbortSignal
  until: number
  /** 지금까지 보낸 요청 수. 1byte씩 주는 서버도 끝이 나게 */
  asked: number
  /** 지금 동시에 청하는 수 */
  pace: number
  /** 답 하나가 가장 빨리 온 시간(ms) */
  fastest: number
  got: number
  /** 읽어야 할 것으로 아는 byte 수 */
  total: number
  progress?: Progress
}

export type Progress = (got: number, total: number) => void

/** 답이 온 시간을 보고 동시에 청하는 수를 고친다 */
function pace(reading: Reading, took: number): void {
  const { parallel, queueLowMs, queueHighMs } = reading.limits
  reading.fastest = Math.min(reading.fastest, took)
  const queued = took - reading.fastest
  if (queued < queueLowMs) reading.pace = Math.min(parallel, reading.pace + 1)
  else if (queued > queueHighMs) reading.pace = Math.max(1, reading.pace - 1)
}

const startReading = (session: Session, handle: Buffer, limits: ReadLimits, signal: AbortSignal, progress?: Progress): Reading => ({
  session,
  handle,
  limits,
  signal,
  until: performance.now() + limits.ms,
  asked: 0,
  pace: Math.min(limits.start, limits.parallel),
  fastest: Infinity,
  got: 0,
  total: 0,
  progress
})

/** position부터 length만큼. 조각 여럿을 한꺼번에 청하고 제자리에 놓는다. 파일이 먼저 끝나면 거기까지 */
async function range(reading: Reading, position: number, length: number): Promise<Buffer> {
  const { session, handle, limits, signal } = reading
  const buffer = Buffer.alloc(length)
  // 서버가 청한 것의 1/64씩 주는 것까지는 받는다
  const maxAsks = Math.ceil((limits.max + 2 * limits.ends) / limits.chunk) * 64 + limits.parallel * 8
  let next = 0
  /** 여기서 파일이 끝났다 */
  let end = length
  let failed = false
  let working = 0
  const running: Promise<void>[] = []
  /** 조각마다 채운 byte 수 */
  const filled: number[] = []
  const worker = async (): Promise<void> => {
    // 동시에 청하는 수가 줄었으면 남는 일꾼은 다음 조각을 잡지 않고 끝난다. 수는 그만두는 자리에서 바로 줄인다:
    // 한 박자라도 늦게(.finally, 바깥의 await 뒤) 줄이면 같은 순간에 답을 받은 일꾼들이 서로 남은 줄 알고 모두 끝난다
    try {
      while (next < end && working <= reading.pace) {
        const from = next
        let at = from
        const stop = Math.min(at + limits.chunk, length)
        next = stop
        // 서버가 짧게 주면 남은 것을 이어서 청한다
        while (at < Math.min(stop, end)) {
          if (signal.aborted) throw new FileError('cancelled')
          if (failed) return
          if (++reading.asked > maxAsks) throw new FileError('failed')
          const sent = performance.now()
          if (sent > reading.until) throw new FileError('too-slow')
          let got: number
          try {
            got = await session.read(handle, buffer, at, stop - at, position + at, reading.until)
          } catch (error) {
            if (!(error instanceof SftpError && error.status === SFTP_STATUS.eof)) throw error
            got = 0
          }
          if (!Number.isInteger(got) || got < 0 || got > stop - at) throw new FileError('failed')
          if (got === 0) end = Math.min(end, at)
          at += got
          filled[from / limits.chunk] = at - from
          pace(reading, performance.now() - sent)
          reading.got += got
          reading.progress?.(reading.got, Math.max(reading.total, reading.got))
          spawn()
        }
      }
    } finally {
      working--
    }
  }
  function spawn(): void {
    while (!failed && working < reading.pace && next < end) {
      working++
      running.push(
        worker().catch((error: unknown) => {
          failed = true
          throw error
        })
      )
    }
  }
  spawn()
  // 핸들을 닫기 전에 보낸 요청이 모두 끝나야 한다. 도는 동안 일꾼이 늘 수 있다
  let rejected: { reason: unknown } | undefined
  for (let i = 0; i < running.length; i++) {
    await running[i]!.catch((reason: unknown) => void (rejected ??= { reason }))
  }
  if (rejected) throw rejected.reason
  // 청하지 않았거나 덜 채운 조각이 있으면 그 자리는 0이다. 어떤 까닭이든 그런 내용은 돌려주지 않는다
  for (let from = 0; from < end; from += limits.chunk) {
    if ((filled[from / limits.chunk] ?? 0) < Math.min(from + limits.chunk, end) - from) throw new FileError('failed')
  }
  return buffer.subarray(0, end)
}

/**
 * 처음부터 파일 끝까지. 크기를 0으로 알려 주는 파일(/proc)과 읽는 동안 커지는 로그가 있어서
 * 알려 준 크기 뒤도 읽어 본다. limit byte를 넘겨 담지 않는다
 */
async function toEnd(reading: Reading, size: number, limit: number): Promise<Buffer> {
  const { chunk, parallel } = reading.limits
  const parts: Buffer[] = []
  let at = 0
  let want = Math.min(size, limit)
  for (;;) {
    if (want > 0) {
      const part = await range(reading, at, want)
      parts.push(part)
      at += part.length
      if (part.length < want) break
    }
    if (at >= limit) break
    // 한 번 물어보고 더 있으면 여럿씩
    const probe = await range(reading, at, Math.min(chunk, limit - at))
    if (probe.length === 0) break
    parts.push(probe)
    at += probe.length
    want = Math.min(chunk * parallel, limit - at)
  }
  return Buffer.concat(parts)
}

/** 끝에 잘린 UTF-8 글자를 뺀 길이 */
function wholeChars(bytes: Buffer): number {
  for (let back = 1; back <= Math.min(4, bytes.length); back++) {
    const byte = bytes[bytes.length - back]!
    if ((byte & 0xc0) === 0x80) continue
    const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1
    return need > back ? bytes.length - back : bytes.length
  }
  return bytes.length
}

/** 앞부분은 마지막 줄바꿈까지. 줄바꿈이 없으면 글자 가운데만 피한다 */
function cutHead(bytes: Buffer): Buffer {
  const line = bytes.lastIndexOf(0x0a)
  return bytes.subarray(0, line >= 0 ? line + 1 : wholeChars(bytes))
}

/** 뒷부분은 첫 줄바꿈 다음부터 */
function cutTail(bytes: Buffer): Buffer {
  const line = bytes.indexOf(0x0a)
  // 끝의 줄바꿈 하나뿐이면 긴 한 줄의 끝이다. 버리지 않는다
  if (line >= 0 && line < bytes.length - 1) return bytes.subarray(line + 1)
  let start = 0
  while (start < 3 && start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start++
  return bytes.subarray(start)
}

export const BOM = Buffer.from([0xef, 0xbb, 0xbf])
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function decode(bytes: Buffer): string {
  if (bytes.includes(0)) throw new FileError('not-text')
  try {
    return utf8.decode(bytes)
  } catch {
    throw new FileError('not-utf8')
  }
}

export function lineEnding(...texts: string[]): LineEnding {
  let crlf = false
  let other = false
  for (const text of texts) {
    // \r\n, 홀로 있는 \r, \n
    for (let at = 0; at < text.length; at++) {
      const code = text.charCodeAt(at)
      if (code === 13 && text.charCodeAt(at + 1) === 10) {
        crlf = true
        at++
      } else if (code === 10 || code === 13) other = true
    }
  }
  return crlf ? (other ? 'mixed' : 'crlf') : 'lf'
}

/**
 * 저장하기 전에 서버의 지금 내용을 보는 것. 상한(limits.max)보다 크면 bytes가 없다.
 * 보통 파일이 아니면 던진다
 */
export async function readCurrent(session: Session, path: string, limits: ReadLimits, signal: AbortSignal): Promise<{ attrs: Attrs; bytes?: Buffer }> {
  let handle: unknown
  try {
    handle = await session.openRead(path)
    if (!Buffer.isBuffer(handle)) throw new FileError('failed')
    const attrs = regular(await session.fstat(handle))
    if (attrs.size > limits.max) return { attrs }
    const reading = startReading(session, handle, limits, signal)
    reading.total = attrs.size
    const { bytes, cut } = await readAll(reading, attrs.size)
    return cut ? { attrs } : { attrs, bytes }
  } catch (error) {
    throw failureOf(error)
  } finally {
    if (Buffer.isBuffer(handle)) await session.closeHandle(handle).catch(() => {})
  }
}

/** 앞에서부터 읽었는데 상한에서 멈춘 것 */
async function readAll(reading: Reading, size: number): Promise<{ bytes: Buffer; cut: boolean }> {
  const bytes = await toEnd(reading, size, reading.limits.max + 1)
  return { bytes, cut: bytes.length > reading.limits.max }
}

export async function readFile(session: Session, path: string, limits: ReadLimits, signal: AbortSignal, progress?: Progress): Promise<ReadFile> {
  let handle: unknown
  try {
    // 열기 전에 본다. FIFO는 여는 것부터 멈춘다
    regular(await session.stat(path))
    if (signal.aborted) throw new FileError('cancelled')
    handle = await session.openRead(path)
  } catch (error) {
    throw failureOf(error)
  }
  if (!Buffer.isBuffer(handle)) throw new FileError('failed')
  const reading = startReading(session, handle, limits, signal, progress)
  try {
    // 그사이 다른 것으로 바뀌었을 수 있다
    let attrs = regular(await session.fstat(handle))
    let head: Buffer | undefined
    reading.total = attrs.size <= limits.max ? attrs.size : limits.ends * 2
    if (attrs.size <= limits.max) {
      const { bytes, cut } = await readAll(reading, attrs.size)
      if (!cut) return await wholeFile(attrs, bytes)
      // 읽는 동안 커졌다. 새 크기가 상한을 넘으면 큰 파일로 본다. 크기를 모르면 앞부분만
      attrs = regular(await session.fstat(handle))
      head = bytes
    }
    if (attrs.size > limits.max) {
      const first = cutHead(await range(reading, 0, limits.ends))
      const last = cutTail(await range(reading, attrs.size - limits.ends, limits.ends))
      return ends(attrs, first, last, attrs.size - first.length - last.length)
    }
    return ends(attrs, cutHead(head!.subarray(0, limits.ends)), Buffer.alloc(0), 0)
  } catch (error) {
    throw failureOf(error)
  } finally {
    await session.closeHandle(handle).catch(() => {})
  }
}

export type Attrs = ReturnType<typeof regular>

const common = ({ size, mode, uid }: Attrs, bom: boolean) => ({ size, mode, ...(uid !== undefined && { uid }), bom })

async function wholeFile(attrs: Attrs, bytes: Buffer): Promise<ReadFile> {
  const bom = bytes.subarray(0, 3).equals(BOM)
  const text = decode(bom ? bytes.subarray(3) : bytes)
  return {
    // 크기를 속이거나 읽는 동안 바뀐 파일은 읽은 만큼이 크기다
    file: { ...common({ ...attrs, size: bytes.length }, bom), eol: lineEnding(text), content: { kind: 'whole', text } },
    snapshot: { size: bytes.length, modifiedAt: attrs.modifiedAt, mode: attrs.mode, cksum: await cksumInPieces(bytes) }
  }
}

function ends(attrs: Attrs, first: Buffer, last: Buffer, skipped: number): ReadFile {
  const bom = first.subarray(0, 3).equals(BOM)
  const head = decode(bom ? first.subarray(3) : first)
  const tail = decode(last)
  return {
    file: { ...common(attrs, bom), eol: lineEnding(head, tail), content: { kind: 'ends', head, tail, skipped: Math.max(0, skipped) } },
    snapshot: { size: attrs.size, modifiedAt: attrs.modifiedAt, mode: attrs.mode }
  }
}
