// 전송(다운로드, 업로드)의 화면 상태와 순서: 살펴보기, 같은 이름 묻기, 시작, 목록. 옮기는 일은 모두 main이 한다
import { create } from 'zustand'
import type { DownloadLook, NameAnswer, SameName, Transfer } from '../../../../shared/models/transfer'
import type { Result } from '../../../../shared/models/result'
import { fileSelectionMax } from '../../../../shared/config/limits'
import { computerName, fileManagerName } from '../../../../shared/config/os'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { removeLookNoticeMs } from '../../config/layout'
import { serverLabel } from '../../lib/serverAddress'
import { transferTickMs } from '../../config/transfer'
import { changeSettings, useData } from '../../stores/data'
import { closeNotices, notify, shortName, updateNotice } from '../../stores/notices'
import { openSettings, selectServer, showSettings, useUi } from '../../stores/ui'
import { sizeText } from '../editor/describe'
import { askSameName, type Question } from '../sameName/store'
import { useWork } from '../files/store'
import { applied, bySetting, reached, restOf, toAsk, type Do, type OnSameName } from './answers'
import { active, detailText, percentOf, sampled, skippedText, speedOf, wordsOf, type Sample } from './format'
import { uploadEnded } from './uploaded'
import { showMacHow } from '../sudo/macHow'
import { askTransfer, type TransferChoice } from '../sudo/ask'

export interface Row extends Transfer {
  /** 뒤로 가지 않는다 */
  percent: number
  speed?: number
  /** 다운로드만. 받기 시작할 때의 다운로드 폴더 */
  to: string
}

interface State {
  rows: Row[]
  /** 살펴보는 것이 길어진 서버와 그 방향 */
  looking: Record<string, Transfer['direction']>
  /** 서버마다 차례를 기다리는 것의 수 */
  queued: Record<string, number>
}

export const useTransfers = create<State>()(() => ({ rows: [], looking: {}, queued: {} }))

const warn = (title: string, body?: string): void => notify({ tag: 'transfer', tone: 'warning', title, ...(body && { body }) })
const without = <T>(all: Record<string, T>, id: string): Record<string, T> => {
  const { [id]: _gone, ...rest } = all
  return rest
}

// ── 목록 ──

const folders = new Map<number, string>()
const speeds = new Map<number, { since: number; samples: Sample[] }>()
const downloadDir = (): string => useData.getState().settings?.files.downloadDir ?? ''

/** 파일 패널이 그 서버의 것을 보이고 있다 */
function watching(serverId: string): boolean {
  const { view, narrow, narrowRight } = useUi.getState()
  if (view.kind !== 'server' || view.serverId !== serverId) return false
  return narrow ? narrowRight : (useData.getState().settings?.general.rightPanel ?? true)
}

/** 그 서버로 가서 파일 패널을 연다 */
export function showTransfers(serverId: string): void {
  selectServer(serverId)
  if (useUi.getState().narrow) useUi.setState({ narrowRight: true })
  else if (useData.getState().settings?.general.rightPanel === false) changeSettings(() => ({ general: { rightPanel: true } }))
}

const viewAction = (serverId: string) => ({ label: '보기', onClick: () => showTransfers(serverId) })

/** 사람이 골라야 이어지는 줄 */
const stuck = (t: Transfer): boolean => t.state === 'asking' || (t.state === 'paused' && !t.auto)

function openFileSettings(): void {
  openSettings()
  showSettings('files')
}

/** 받은 파일에 표시를 붙인다는 것과 끄는 곳을 한 번만 알린다. 그사이 껐으면 다음에 */
async function tellMarked(): Promise<void> {
  if (!useData.getState().settings?.files.markDownloads || !(await api.screen.claimMarkNotice())) return
  notify({
    tag: 'download-mark',
    // 한 번만 뜨는 것이라 닫거나 누를 때까지 남긴다. success는 저절로 닫힌다
    tone: 'info',
    title: '받은 파일에 "인터넷에서 받음" 표시를 붙였어요',
    body: '앱이나 스크립트를 열 때 macOS가 확인해요. 설정에서 끌 수 있어요',
    actions: [{ label: '설정 열기', onClick: () => (closeNotices('download-mark'), openFileSettings()) }]
  })
}

/** 처음 받은 목록의 끝난 줄은 알리지 않는다 */
function take(all: Transfer[], first = false): void {
  const before = new Map(useTransfers.getState().rows.map((row) => [row.id, row]))
  const now = performance.now()
  const rows = all.map((one): Row => {
    const old = before.get(one.id)
    if (!folders.has(one.id)) folders.set(one.id, downloadDir())
    let speed: number | undefined
    if (one.state === 'running') {
      const kept = speeds.get(one.id) ?? { since: now, samples: [] }
      kept.samples = sampled(kept.samples, { at: now, bytes: one.bytesDone })
      speeds.set(one.id, kept)
      speed = speedOf(kept.samples, kept.since)
    } else speeds.delete(one.id)
    /** 지금 끝났다 */
    const ended = !first && !active(one) && (!old || active(old))
    // 묻는 동안에도 올라간 것은 트리에 보인다
    const asked = !first && one.state === 'asking' && old?.state !== 'asking'
    if ((ended || asked) && one.direction === 'upload') uploadEnded(one)
    if (ended && one.marked && one.state !== 'cancelled') void tellMarked()
    if (old && stuck(old) && !stuck(one)) closeNotices(`transfer:${one.id}`)
    // 되살린 줄(까닭 없는 멈춤)은 켤 때 한꺼번에 알린다
    if (!first && stuck(one) && !(old && stuck(old)) && (one.state === 'asking' || one.message !== undefined) && !watching(one.serverId)) {
      const name = shortName(revealed(one.name))
      notify({ tag: `transfer:${one.id}`, tone: 'warning', title: `${wordsOf(one.direction).noun}가 멈췄어요`, body: `${name}: ${detailText(one, undefined, computerName(window.api.os))}`, actions: [viewAction(one.serverId)] })
    }
    if (ended && one.state !== 'cancelled' && !watching(one.serverId)) {
      const verb = wordsOf(one.direction).noun
      const name = shortName(revealed(one.name))
      notify(
        one.state === 'done'
          ? { tag: `transfer:${one.id}`, tone: 'success', title: `${verb}가 끝났어요`, body: [name, skippedText(one.skipped)].filter(Boolean).join(' · ') }
          : { tag: `transfer:${one.id}`, tone: 'warning', title: `${verb}가 멈췄어요`, body: `${name}: ${one.message ?? ''}` }
      )
    }
    // 멈춘 줄은 이어 할 곳을 글에 적으므로 진짜 값. 도는 줄은 뒤로 가지 않는다
    const percent = one.state === 'paused' || one.state === 'asking' ? percentOf(one) : Math.max(old?.percent ?? 0, percentOf(one))
    return { ...one, percent, speed, to: folders.get(one.id)! }
  })
  useTransfers.setState({ rows })
  settleRestored(rows)
  tick()
}

let timer: ReturnType<typeof setTimeout> | undefined
/** 알림이 없는 동안에도 속도가 줄어들게 */
function tick(): void {
  clearTimeout(timer)
  if (!useTransfers.getState().rows.some((row) => row.state === 'running')) return
  timer = setTimeout(() => take(useTransfers.getState().rows), transferTickMs)
}

/** 켤 때의 알림에 센 줄과, 알림이 지금 말하는 줄 */
let restoredIds: number[] = []
let restoredSaid = ''

function restoredNotice(lines: Transfer[]) {
  const one = lines[0]!
  const server = useData.getState().servers.find((s) => s.id === one.serverId)?.name ?? ''
  const servers = [...new Set(lines.map((line) => line.serverId))]
  return {
    title: `멈춘 전송이 ${lines.length}개 있어요`,
    body: `${server} · ${shortName(revealed(one.name))}${lines.length > 1 ? ` 외 ${lines.length - 1}개` : ''}`,
    actions: [{ label: '모두 이어서', onClick: () => void resumeAll(...servers) }, viewAction(one.serverId)]
  }
}

/** 이어 했거나 취소한 줄은 알림에서 뺀다. 하나도 안 남으면 알림도 닫는다 */
function settleRestored(rows: Transfer[]): void {
  if (!restoredIds.length) return
  const left = restoredIds.flatMap((id) => rows.find((row) => row.id === id && row.state === 'paused') ?? [])
  if (!left.length) {
    restoredIds = []
    closeNotices('transfer-restored')
    return
  }
  const said = left.map((line) => line.id).join()
  if (said === restoredSaid) return
  restoredSaid = said
  updateNotice('transfer-restored', restoredNotice(left))
}

/** 켰을 때 멈춘 줄이 있으면 하나로 알린다. 저절로 시작하지 않는다. 서버 이름을 읽은 뒤에 */
function tellRestored(restored: Transfer[]): void {
  // 서버 이름을 기다리는 동안 이어 했거나 지운 것은 뺀다
  const rows = useTransfers.getState().rows
  const lines = rows.length ? restored.filter((line) => rows.some((row) => row.id === line.id && row.state === 'paused')) : restored
  if (!lines.length) return
  if (!useData.getState().loaded) {
    const stop = useData.subscribe((data) => {
      if (!data.loaded) return
      stop()
      tellRestored(lines)
    })
    return
  }
  restoredIds = lines.map((line) => line.id)
  restoredSaid = restoredIds.join()
  notify({ tag: 'transfer-restored', tone: 'warning', ...restoredNotice(lines) })
}

export function watchTransfers(): () => void {
  let told = false
  const stop = api.transfers.onChanged((all) => {
    told = true
    take(all)
  })
  void api.transfers.list().then((all) => !told && take(all, true))
  void api.transfers.takeRestored().then(tellRestored)
  return () => {
    stop()
    clearTimeout(timer)
  }
}

/** 창의 표에 적는 것: 업로드는 올릴 폴더, 다운로드는 창이 맡는 줄들의 이름(서버의 경로는 화면이 모른다) */
const askLine = (line: Transfer, must: boolean, together: Transfer[] = [line], retry = false): Promise<TransferChoice> =>
  askTransfer(line.serverId, line.direction, { items: line.direction === 'upload' ? [line.folder ?? ''] : together.map((one) => one.name), must, ...(retry && { retry }) })

/** 창 한 번이 맡는 줄: 업로드는 폴더마다, 다운로드는 서버마다 */
const coverKey = (line: Transfer): string => `${line.serverId}\0${line.direction}\0${line.direction === 'upload' ? line.folder : ''}`

/**
 * 줄 하나를 이어 한다. 앱이 창을 거치라고 하면 띄운다. false면 사용자가 창을 닫았다.
 * covered: 앞의 창이 맡은 줄. together: 창을 띄우면 그 창이 맡는 줄
 */
async function resumeLine(line: Transfer, answer?: 'source' | 'target', count?: number, covered?: Set<number>, together: Transfer[] = [line]): Promise<boolean> {
  if (!covered?.has(line.id)) {
    const result = await api.transfers.resume(line.id, answer, count)
    if (result.ok) return true
    if (result.code !== 'need-admin') {
      warn(result.message)
      return true
    }
    const choice = await askLine(line, true, together)
    // 창을 띄우지 못한 줄은 두고 다음 줄로 간다
    if (choice !== 'admin') return choice !== 'closed'
    for (const one of together) covered?.add(one.id)
  }
  // 답은 창을 거친 뒤에도 그대로
  const result = await api.transfers.resume(line.id, answer, count, true)
  if (!result.ok) warn(result.message)
  return true
}

/** 창이 뜬 줄에 또 누른 것은 흘린다 */
const resuming = new Set<number>()

export async function resumeTransfer(line: Transfer, answer?: 'source' | 'target', count?: number): Promise<void> {
  if (resuming.has(line.id)) return
  resuming.add(line.id)
  try {
    await resumeLine(line, answer, count)
  } finally {
    resuming.delete(line.id)
  }
}

/** [관리자로 다시 시도] */
export async function retryAsAdmin(line: Transfer): Promise<void> {
  if (resuming.has(line.id)) return
  resuming.add(line.id)
  try {
    if ((await askLine(line, false, [line], true)) !== 'admin') return
    const result = await api.transfers.resume(line.id, undefined, undefined, true)
    if (!result.ok) warn(result.message)
  } finally {
    resuming.delete(line.id)
  }
}

let resumingAll = false

/** [모두 이어서]: 먼저 묻지 않고 할 수 있는 것을, 그다음 남은 관리자 줄을 하나씩. 창을 닫으면 거기서 그만둔다 */
export async function resumeAll(...serverIds: string[]): Promise<void> {
  if (resumingAll) return
  resumingAll = true
  try {
    await Promise.all(serverIds.map((serverId) => api.transfers.resumeAll(serverId)))
    const waiting = (all: Transfer[]): Transfer[] => all.filter((t) => serverIds.includes(t.serverId) && t.state === 'paused' && t.needsPassword)
    const covered = new Set<number>()
    const first = waiting(await api.transfers.list()).map((t) => t.id)
    for (const id of first) {
      // 앞의 창이 떠 있는 동안 지웠거나 이어졌을 수 있다. 그사이 새로 생긴 줄은 맡지 않는다
      const now = waiting(await api.transfers.list()).filter((t) => first.includes(t.id))
      const line = now.find((t) => t.id === id)
      if (line && !(await resumeLine(line, undefined, undefined, covered, now.filter((t) => coverKey(t) === coverKey(line))))) return
    }
  } finally {
    resumingAll = false
  }
}
export const cancelTransfer = (id: number): void => void api.transfers.cancel(id)
export const removeTransfer = (id: number): void => void api.transfers.remove(id)
export const cancelAll = (serverId: string): void => void api.transfers.cancelAll(serverId)
export const clearDone = (serverId: string): void => void api.transfers.clearDone(serverId)

export async function reveal(id: number): Promise<void> {
  const result = await api.transfers.reveal(id)
  if (!result.ok) warn(result.message)
}

// ── 시작 ──

/** 어디에서 어디로. folder는 다운로드면 이 PC의 다운로드 폴더, 업로드면 서버의 폴더 */
interface Way {
  direction: Transfer['direction']
  folder: string
  /** 다운로드만. 고른 것 */
  paths?: string[]
}

/** 서버마다 살펴보고 묻는 것은 하나씩. 앞의 것이 끝나면 다음 것 */
const turns = new Map<string, Promise<unknown>>()
/** 지금 차례의 것. 그만두면 지운다. picked: 다운로드로 고른 것 */
const preparing = new Map<string, { picked?: string }>()
/** 서버마다 기다리거나 살펴보는 다운로드. 고른 것이 똑같은 것만 흘린다 */
const downloading = new Map<string, Set<string>>()
const waitingBy = (serverId: string, by: number): void => useTransfers.setState((s) => ({ queued: { ...s.queued, [serverId]: (s.queued[serverId] ?? 0) + by } }))
const hideLooking = (serverId: string): void => useTransfers.setState((s) => ({ looking: without(s.looking, serverId) }))

/** [취소]: 지금 살펴보는 것만. 기다리는 것은 이어서 한다 */
export function cancelTransferLook(serverId: string): void {
  const picked = preparing.get(serverId)?.picked
  if (picked !== undefined) downloading.get(serverId)?.delete(picked)
  preparing.delete(serverId)
  hideLooking(serverId)
  useWork.setState((s) => ({ lookStopped: s.lookStopped + 1 }))
  void api.transfers.lookCancel(serverId).catch(() => {})
}

type Look = (slowFrom: () => void) => Promise<Result<DownloadLook> | null>

function inTurn(serverId: string, way: Way, look: Look, picked?: string): Promise<void> {
  waitingBy(serverId, 1)
  const next = (turns.get(serverId) ?? Promise.resolve()).then(() => {
    waitingBy(serverId, -1)
    return go(serverId, way, look, picked)
  })
  turns.set(
    serverId,
    next.catch(() => {})
  )
  return next
}

/** 받는 폴더가 없으면 설정에서 고를 수 있게. 맥이 막은 폴더는 여는 방법을 */
function refused(code: string, message: string): void {
  if (code === 'mac-protected') return notify({ tag: 'transfer', tone: 'warning', title: message, actions: [{ label: '여는 방법', onClick: showMacHow }] })
  if (code !== 'folder-missing') return warn(message)
  notify({ tag: 'transfer', tone: 'warning', title: message, actions: [{ label: '설정 열기', onClick: openFileSettings }] })
}

/** 살펴보고, 같은 이름을 묻고, 시작한다 */
async function go(serverId: string, way: Way, find: Look, picked?: string): Promise<void> {
  // 기다리는 동안 목록에서 지운 서버
  if (!useData.getState().servers.some((s) => s.id === serverId)) return
  const mine = { picked }
  preparing.set(serverId, mine)
  const current = (): boolean => preparing.get(serverId) === mine
  let slow: ReturnType<typeof setTimeout> | undefined
  const slowFrom = (): void => {
    clearTimeout(slow)
    slow = setTimeout(() => current() && useTransfers.setState((s) => ({ looking: { ...s.looking, [serverId]: way.direction } })), removeLookNoticeMs)
  }
  const words = wordsOf(way.direction)
  const drop = (): void => void api.transfers.lookCancel(serverId)
  /** 창에서 그러라고 한 뒤에 다시 살펴본다 */
  const asAdmin = async (asked: number): Promise<Result<DownloadLook>> => {
    slowFrom()
    const again = await api.transfers.lookAsAdmin(serverId, asked)
    clearTimeout(slow)
    hideLooking(serverId)
    return again
  }
  try {
    let look = await find(slowFrom)
    clearTimeout(slow)
    hideLooking(serverId)
    if (current() && look) {
      const items = way.direction === 'upload' ? [way.folder] : (way.paths ?? [])
      if (!look.ok && look.code === 'need-admin') {
        // 창을 닫았으면 아무것도 하지 않고 알림도 없다
        if ((await askTransfer(serverId, way.direction, { items })) !== 'admin' || !current()) return drop()
        look = await asAdmin(look.asked!)
        // 다시 살펴보고도 못 한 것은 main에 남기지 않는다
        if (!look.ok) drop()
      } else if (look.ok && look.value.needsAdmin) {
        const choice = await askTransfer(serverId, way.direction, { items, denied: look.value.skipped.denied })
        if (choice === 'closed' || choice === 'failed' || !current()) return drop()
        if (choice === 'admin') {
          look = await asAdmin(look.value.ticket)
          if (!look.ok) drop()
        }
      }
    }
    if (!current()) {
      // 고르는 창이 뜬 채 그만둔 것
      if (look?.ok) drop()
      return
    }
    if (!look) return
    if (!look.ok) {
      if (look.code !== 'cancelled') refused(look.code, look.message)
      return
    }
    const { ticket, same, skipped } = look.value
    const answers = await answerSame(serverId, ticket, way, same, current)
    if (!answers) return void api.transfers.lookCancel(serverId)
    const started = await api.transfers.start(serverId, ticket, answers)
    if (!started.ok) {
      // 다시 쓰지 않을 표를 main에 남기지 않는다. 남으면 끝나면 끄려는 기다림이 끝나지 않는다
      if (started.code !== 'stale') void api.transfers.lookCancel(serverId)
      return refused(started.code, started.message)
    }
    if (way.direction === 'download') {
      for (const id of started.value) folders.set(id, way.folder)
      // 먼저 온 알림의 줄에도
      useTransfers.setState((s) => ({ rows: s.rows.map((row) => (started.value.includes(row.id) ? { ...row, to: way.folder } : row)) }))
    }
    if (!started.value.length) {
      const why = skippedText(skipped) ?? (answers.some((one) => one.do === 'skip') ? '같은 이름은 건너뛰었어요' : `${words.able} 파일이 아니에요`)
      warn(`${words.what}이 없어요`, why)
    }
  } finally {
    clearTimeout(slow)
    if (current()) {
      hideLooking(serverId)
      preparing.delete(serverId)
    }
  }
}

export async function download(serverId: string, paths: string[]): Promise<void> {
  if (!paths.length) return
  if (paths.length > fileSelectionMax) return warn(`한 번에 ${fileSelectionMax}개까지 다운로드할 수 있어요`)
  const picked = [...paths].sort().join('\0')
  const mine = downloading.get(serverId) ?? new Set<string>()
  downloading.set(serverId, mine)
  // 똑같은 것을 또 누른 것만 흘린다
  if (mine.has(picked)) return
  mine.add(picked)
  const way: Way = { direction: 'download', folder: downloadDir(), paths }
  try {
    await inTurn(
      serverId,
      way,
      (slowFrom) => {
        slowFrom()
        return api.transfers.look(serverId, paths)
      },
      picked
    )
  } finally {
    mine.delete(picked)
  }
}

/** 끌어다 놓은 것 */
export async function uploadFiles(serverId: string, folder: string, files: File[]): Promise<void> {
  if (!files.length) return
  if (files.length > fileSelectionMax) return warn(`한 번에 ${fileSelectionMax}개까지 올릴 수 있어요`)
  await inTurn(serverId, { direction: 'upload', folder }, async (slowFrom) => {
    slowFrom()
    const look = await api.transfers.lookUpload(serverId, folder, files)
    // 경로가 없는 것(사진 앱이나 메일에서 끌어온 것)
    if (!look.ok && look.code === 'invalid-request') {
      warn('이 파일은 바로 올릴 수 없어요', `${fileManagerName(window.api.os)}에 저장한 뒤 올려 주세요`)
      return null
    }
    return look
  })
}

/** 메뉴의 [업로드]: main이 고르는 창을 띄운다 */
export async function pickAndUpload(serverId: string, folder: string, what: 'file' | 'folder'): Promise<void> {
  await inTurn(serverId, { direction: 'upload', folder }, async (slowFrom) => {
    const stop = api.transfers.onPicked((id) => id === serverId && slowFrom())
    try {
      return await api.transfers.pickUpload(serverId, folder, what)
    } finally {
      stop()
    }
  })
}

/** 설정대로 하고 남은 것은 묻는다. 모두 취소하면 undefined */
async function answerSame(serverId: string, ticket: number, way: Way, same: SameName[], current: () => boolean): Promise<NameAnswer[] | undefined> {
  const answers = new Map<number, NameAnswer>()
  const setting = useData.getState().settings?.files.onSameName ?? 'ask'
  let forAll: Do | undefined
  /** 실제로 물은 수 */
  let asked = 0
  for (const [index, one] of same.entries()) {
    if (!reached(one, same, answers)) continue
    const decided = bySetting(one, setting) ?? (forAll && applied(one, forAll))
    if (decided) {
      answers.set(one.key, decided)
      continue
    }
    // 창은 그 서버의 화면 위에
    selectServer(serverId)
    const count = { at: asked + 1, of: asked + 1 + toAsk(same, index, answers, setting, forAll) }
    asked++
    const answer = await askSameName(question(serverId, ticket, way, same, index, answers, setting, count), current)
    if (!answer || !current()) return undefined
    answers.set(one.key, answer.do === 'rename' ? { key: one.key, do: 'rename', name: answer.name } : { key: one.key, do: answer.do })
    if (answer.all) forAll = answer.do
  }
  return [...answers.values()]
}

function question(serverId: string, ticket: number, way: Way, same: SameName[], index: number, answers: ReadonlyMap<number, NameAnswer>, setting: OnSameName, count: { at: number; of: number }): Question {
  const one = same[index]!
  const up = way.direction === 'upload'
  const words = wordsOf(way.direction)
  const computer = computerName(window.api.os)
  const server = useData.getState().servers.find((s) => s.id === serverId)
  const folder = one.incoming === 'dir'
  const what = (kind: SameName['existing'], size: number): string => (kind === 'dir' ? '폴더' : kind === 'other' ? '링크·특수 파일' : sizeText(size))
  const options: Question['options'] = [
    one.canMerge
      ? { value: 'merge', label: '합치기', hint: '없는 파일은 넣고, 같은 이름의 파일은 다시 물어봐요' }
      : { value: 'overwrite', label: '덮어쓰기', hint: one.canOverwrite ? (up ? '서버 파일의 권한과 소유자는 그대로 둬요' : `이 ${computer}의 파일을 받을 파일로 바꿔요`) : folder || one.existing === 'dir' ? '폴더는 덮어쓰지 않아요' : '파일끼리만 덮어써요', off: !one.canOverwrite },
    { value: 'skip', label: '건너뛰기', hint: `이 항목은 ${up ? '올리지' : '받지'} 않아요` },
    { value: 'rename', label: `이름 바꿔서 ${words.noun}`, hint: '' }
  ]
  return {
    serverId,
    // 받는 쪽에 있는 것의 종류로
    title: one.existing === 'dir' ? '같은 이름의 폴더가 있어요' : one.existing === 'file' ? '같은 이름의 파일이 있어요' : '같은 이름이 있어요',
    place: up ? `${server ? serverLabel(server) : ''} · 올릴 폴더 ${revealed(way.folder)}` : `받는 폴더 · ${revealed(way.folder)}`,
    path: one.path,
    note: count.of > 1 ? `같은 이름 ${count.of}개 중 ${count.at}번째` : undefined,
    there: { label: up ? '서버에 있는 것' : `이 ${computer}에 있는 것`, what: what(one.existing, one.there.size), modifiedAt: one.there.modifiedAt },
    coming: { label: `${words.coming} ${folder ? '폴더' : '파일'}`, what: what(one.incoming, one.coming.size), modifiedAt: one.coming.modifiedAt },
    options,
    initial: one.canMerge ? 'merge' : 'rename',
    rename: { suggested: one.suggested, isFolder: folder, verb: up ? '올려요' : '받아요', check: (name) => api.transfers.checkName(serverId, ticket, one.key, name) },
    rest: (choice) => restOf(same, index, answers, choice, setting),
    many: count.of > 1
  }
}
