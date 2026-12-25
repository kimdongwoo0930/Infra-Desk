// 암호 걸린 키는 따로 도는 일꾼에서 푼다. 횟수가 많으면 몇 초씩 걸려서 main에서 풀면 앱이 멈춘다.
// 암호와 푼 키는 일꾼과 함께 없어진다
import { createRequire } from 'node:module'
import { Worker } from 'node:worker_threads'
import ssh2 from 'ssh2'

/**
 * 따로 둔 파일이 아니라 글로 띄워서 개발, 빌드(asar), 테스트 어디서나 같은 코드가 돈다.
 * ssh2의 자리만 main에서 찾아 건넨다
 */
const WORKER = `
const { workerData, parentPort } = require('node:worker_threads')
const ssh2 = require(workerData.ssh2)
const data = Buffer.from(workerData.data)
let answer = { error: '' }
try {
  const parsed = ssh2.utils.parseKey(data, workerData.passphrase)
  const key = Array.isArray(parsed) ? parsed[0] : parsed
  if (key instanceof Error) answer = { error: key.message }
  else if (key) {
    const fields = {}
    for (const symbol of Object.getOwnPropertySymbols(key)) fields[symbol.description] = key[symbol]
    answer = { type: key.type, comment: key.comment, fields }
  }
} catch {
  // 키나 암호의 탓인지 모른다
  answer = { crashed: true }
}
data.fill(0)
parentPort.postMessage(answer)
`

type Answer = { error: string } | { crashed: true } | { type: string; comment: string; fields: Record<string, unknown> }

export type Unlocked =
  | { ok: true; key: ssh2.ParsedKey }
  | { ok: false; reason: 'error'; message: string }
  /** 일꾼이 답하지 못하고 끝남. 암호가 맞는지 모른다 */
  | { ok: false; reason: 'crashed' }
  | { ok: false; reason: 'stopped' }

/** 일꾼이 돌려준 조각을 담을 빈 키. 키의 모양(prototype과 symbol)은 ssh2만 안다 */
let sample: ssh2.ParsedKey | undefined

/**
 * ssh2가 만든 ed25519 키는 250번에 한 번쯤 ssh2가 다시 읽지 못한다. 읽히는 것이 나올 때까지 만들고,
 * 읽지 못한 것은 기억하지 않는다
 */
function sampleKey(): ssh2.ParsedKey | undefined {
  for (let i = 0; !sample && i < 20; i++) {
    const parsed = ssh2.utils.parseKey(ssh2.utils.generateKeyPairSync('ed25519').private)
    const key = Array.isArray(parsed) ? parsed[0] : parsed
    if (key && !(key instanceof Error)) sample = key
  }
  return sample
}

function rebuild({ type, comment, fields }: Extract<Answer, { type: string }>): ssh2.ParsedKey | undefined {
  const sample = sampleKey()
  if (!sample) return undefined
  const key = Object.create(Object.getPrototypeOf(sample)) as Record<string | symbol, unknown>
  key['type'] = type
  key['comment'] = comment
  for (const symbol of Object.getOwnPropertySymbols(sample)) {
    const value = fields[symbol.description!]
    // 건너오면서 Buffer가 Uint8Array가 된다
    key[symbol] = value instanceof Uint8Array ? Buffer.from(value) : value
  }
  return key as unknown as ssh2.ParsedKey
}

/** signal이 울리면 일꾼을 끝내고 바로 돌아온다 */
export function unlockKey(data: Buffer, passphrase: string, signal?: AbortSignal): Promise<Unlocked> {
  if (signal?.aborted) return Promise.resolve({ ok: false, reason: 'stopped' })
  return new Promise((resolve) => {
    let worker: Worker
    try {
      worker = new Worker(WORKER, {
        eval: true,
        workerData: { ssh2: createRequire(import.meta.url).resolve('ssh2'), data: new Uint8Array(data), passphrase }
      })
    } catch {
      // 일꾼을 만들지 못할 만큼 모자란 때
      return resolve({ ok: false, reason: 'crashed' })
    }
    const done = (result: Unlocked): void => {
      signal?.removeEventListener('abort', stop)
      void worker.terminate()
      resolve(result)
    }
    const stop = (): void => done({ ok: false, reason: 'stopped' })
    signal?.addEventListener('abort', stop, { once: true })
    const read = (answer: Answer): Unlocked => {
      if ('error' in answer) return { ok: false, reason: 'error', message: answer.error }
      const key = 'crashed' in answer ? undefined : rebuild(answer)
      return key ? { ok: true, key } : { ok: false, reason: 'crashed' }
    }
    worker
      .once('message', (answer: Answer) => done(read(answer)))
      // Node는 'exit'를 알리기 전에 남은 'message'를 먼저 건넨다. 여기까지 왔으면 답이 없는 것이다
      .once('error', () => done({ ok: false, reason: 'crashed' }))
      .once('exit', () => done({ ok: false, reason: 'crashed' }))
  })
}
