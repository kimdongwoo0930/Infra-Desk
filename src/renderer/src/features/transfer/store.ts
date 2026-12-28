// 다운로드의 화면 상태와 순서: 살펴보기, 같은 이름 묻기, 시작, 목록. 받는 일은 모두 main이 한다
import { create } from 'zustand'
import type { NameAnswer, SameName, Transfer } from '../../../../shared/models/transfer'
import { fileSelectionMax } from '../../../../shared/config/limits'
import { computerName } from '../../../../shared/config/os'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { removeLookNoticeMs } from '../../config/layout'
import { transferTickMs } from '../../config/transfer'
import { useData } from '../../stores/data'
import { notify, shortName } from '../../stores/notices'
import { selectServer, useUi } from '../../stores/ui'
import { sizeText } from '../editor/describe'
import { askSameName, type Question } from '../sameName/store'
import { useWork } from '../files/store'
import { applied, bySetting, reached, restOf, type Do, type OnSameName } from './answers'
import { active, percentOf, sampled, skippedText, speedOf, type Sample } from './format'

export interface Row extends Transfer {
  /** 뒤로 가지 않는다 */
  percent: number
  speed?: number
  /** 받기 시작할 때의 다운로드 폴더 */
  to: string
}

interface State {
  rows: Row[]
  /** 살펴보는 것이 길어진 서버 */
  looking: Record<string, true>
}

export const useTransfers = create<State>()(() => ({ rows: [], looking: {} }))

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
    if (!first && (one.state === 'done' || one.state === 'stopped') && (!old || active(old)) && !watching(one.serverId)) {
      const name = shortName(revealed(one.name))
      notify(
        one.state === 'done'
          ? { tag: `transfer:${one.id}`, tone: 'success', title: '다운로드가 끝났어요', body: [name, skippedText(one.skipped)].filter(Boolean).join(' · ') }
          : { tag: `transfer:${one.id}`, tone: 'warning', title: '다운로드가 멈췄어요', body: `${name}: ${one.message ?? ''}` }
      )
    }
    return { ...one, percent: Math.max(old?.percent ?? 0, percentOf(one)), speed, to: folders.get(one.id)! }
  })
  useTransfers.setState({ rows })
  tick()
}

let timer: ReturnType<typeof setTimeout> | undefined
/** 알림이 없는 동안에도 속도가 줄어들게 */
function tick(): void {
  clearTimeout(timer)
  if (!useTransfers.getState().rows.some((row) => row.state === 'running')) return
  timer = setTimeout(() => take(useTransfers.getState().rows), transferTickMs)
}

export function watchTransfers(): () => void {
  let told = false
  const stop = api.transfers.onChanged((all) => {
    told = true
    take(all)
  })
  void api.transfers.list().then((all) => !told && take(all, true))
  return () => {
    stop()
    clearTimeout(timer)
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

/** 서버마다 살펴보고 묻는 것은 하나 */
const preparing = new Map<string, object>()
const hideLooking = (serverId: string): void => useTransfers.setState((s) => ({ looking: without(s.looking, serverId) }))

export function cancelDownloadLook(serverId: string): void {
  preparing.delete(serverId)
  hideLooking(serverId)
  useWork.setState((s) => ({ lookStopped: s.lookStopped + 1 }))
  void api.transfers.lookCancel(serverId).catch(() => {})
}

export async function download(serverId: string, paths: string[]): Promise<void> {
  if (!paths.length || preparing.has(serverId)) return
  if (paths.length > fileSelectionMax) return warn(`한 번에 ${fileSelectionMax}개까지 다운로드할 수 있어요`)
  const mine = {}
  preparing.set(serverId, mine)
  const current = (): boolean => preparing.get(serverId) === mine
  const slow = setTimeout(() => current() && useTransfers.setState((s) => ({ looking: { ...s.looking, [serverId]: true as const } })), removeLookNoticeMs)
  /** 받는 폴더의 글. 창과 목록에 적는다 */
  const to = downloadDir()
  try {
    const look = await api.transfers.look(serverId, paths)
    clearTimeout(slow)
    hideLooking(serverId)
    if (!current()) return
    if (!look.ok) {
      if (look.code !== 'cancelled') warn(look.message)
      return
    }
    const { ticket, same, skipped } = look.value
    const answers = await answerSame(serverId, ticket, to, same, current)
    if (!answers) return void api.transfers.lookCancel(serverId)
    const started = await api.transfers.start(serverId, ticket, answers)
    if (!started.ok) return warn(started.message)
    for (const id of started.value) folders.set(id, to)
    // 먼저 온 알림의 줄에도
    useTransfers.setState((s) => ({ rows: s.rows.map((row) => (started.value.includes(row.id) ? { ...row, to } : row)) }))
    if (!started.value.length) {
      const why = skippedText(skipped) ?? (answers.some((one) => one.do === 'skip') ? '같은 이름은 건너뛰었어요' : '받을 수 있는 파일이 아니에요')
      warn('받을 것이 없어요', why)
    }
  } finally {
    clearTimeout(slow)
    if (current()) {
      hideLooking(serverId)
      preparing.delete(serverId)
    }
  }
}

/** 설정대로 하고 남은 것은 묻는다. 모두 취소하면 undefined */
async function answerSame(serverId: string, ticket: number, to: string, same: SameName[], current: () => boolean): Promise<NameAnswer[] | undefined> {
  const answers = new Map<number, NameAnswer>()
  const setting = useData.getState().settings?.files.onSameName ?? 'ask'
  let forAll: Do | undefined
  for (const [index, one] of same.entries()) {
    if (!reached(one, same, answers)) continue
    const decided = bySetting(one, setting) ?? (forAll && applied(one, forAll))
    if (decided) {
      answers.set(one.key, decided)
      continue
    }
    // 창은 그 서버의 화면 위에
    selectServer(serverId)
    const answer = await askSameName(question(serverId, ticket, to, same, index, answers, setting), current)
    if (!answer || !current()) return undefined
    answers.set(one.key, answer.do === 'rename' ? { key: one.key, do: 'rename', name: answer.name } : { key: one.key, do: answer.do })
    if (answer.all) forAll = answer.do
  }
  return [...answers.values()]
}

function question(serverId: string, ticket: number, to: string, same: SameName[], index: number, answers: ReadonlyMap<number, NameAnswer>, setting: OnSameName): Question {
  const one = same[index]!
  const computer = computerName(window.api.os)
  const folder = one.incoming === 'dir'
  const what = (kind: SameName['existing'], size: number): string => (kind === 'dir' ? '폴더' : kind === 'other' ? '링크·특수 파일' : sizeText(size))
  const options: Question['options'] = [
    one.canMerge
      ? { value: 'merge', label: '합치기', hint: '없는 파일은 넣고, 같은 이름의 파일은 다시 물어봐요' }
      : { value: 'overwrite', label: '덮어쓰기', hint: one.canOverwrite ? `이 ${computer}의 파일을 받을 파일로 바꿔요` : folder || one.existing === 'dir' ? '폴더는 덮어쓰지 않아요' : '파일끼리만 덮어써요', off: !one.canOverwrite },
    { value: 'skip', label: '건너뛰기', hint: '이 항목은 받지 않아요' },
    { value: 'rename', label: '이름 바꿔서 다운로드', hint: '' }
  ]
  return {
    serverId,
    title: folder ? '같은 이름의 폴더가 있어요' : '같은 이름의 파일이 있어요',
    place: `받는 폴더 · ${revealed(to)}`,
    path: one.path,
    note: same.length > 1 ? `같은 이름 ${same.length}개 중 ${index + 1}번째` : undefined,
    there: { label: `이 ${computer}에 있는 것`, what: what(one.existing, one.there.size), modifiedAt: one.there.modifiedAt },
    coming: { label: folder ? '받을 폴더' : '받을 파일', what: what(one.incoming, one.coming.size), modifiedAt: one.coming.modifiedAt },
    options,
    initial: one.canMerge ? 'merge' : 'rename',
    rename: { suggested: one.suggested, isFolder: folder, verb: '받아요', check: (name) => api.transfers.checkName(serverId, ticket, one.key, name) },
    rest: (choice) => restOf(same, index, answers, choice, setting),
    many: same.length > 1
  }
}
