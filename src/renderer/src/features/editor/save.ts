// 저장, 바뀌었는지 보기, 탭 닫기 전의 물음. Monaco를 가져오지 않는다
import type { OpenedFile, SaveOutcome } from '../../../../shared/models'
import { fileCheckEveryMs, fileDiffLimits } from '../../../../shared/config/limits'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { statusOf } from '../../lib/status'
import { useData } from '../../stores/data'
import { closeNotices, notify } from '../../stores/notices'
import { askSave } from '../sudo/ask'
import { CANCEL, choose } from './ask'
import { buffers } from './buffers'
import { diffLines } from './diff'
import { docKey, patchDoc, reloadDoc, useDocs, type Doc } from './store'

export const NOT_CONNECTED = '서버에 연결되면 저장할 수 있어요'

export const nameOf = (path: string): string => revealed(path.slice(path.lastIndexOf('/') + 1))

const docOf = (key: string): Doc | undefined => useDocs.getState().docs[key]
const connected = (serverId: string): boolean => statusOf(useData.getState().statuses, serverId) === 'connected'
const noticeTag = (key: string): string => `save:${key}`

const running = new Map<string, { again: boolean; done: Promise<boolean> }>()

/**
 * 저장한다. 저장하는 중에 또 부르면 끝난 뒤에 마지막 글로 한 번 더.
 * true면 저장됐다(그 뒤에 친 것은 남아 있을 수 있다)
 */
export function saveDoc(serverId: string, path: string): Promise<boolean> {
  const key = docKey(serverId, path)
  const now = running.get(key)
  if (now) {
    now.again = true
    return now.done
  }
  if (!docOf(key)?.dirty) return Promise.resolve(true)
  const job = { again: false, done: Promise.resolve(false) }
  running.set(key, job)
  job.done = (async () => {
    try {
      let saved: boolean
      do {
        job.again = false
        saved = await once(serverId, path)
      } while (saved && job.again && docOf(key)?.dirty)
      return saved
    } finally {
      running.delete(key)
      patchDoc(key, { saving: false })
    }
  })()
  return job.done
}

async function once(serverId: string, path: string): Promise<boolean> {
  const key = docKey(serverId, path)
  const file = docOf(key)?.file
  const buffer = buffers.get(key)
  if (!file || !buffer || file.content.kind !== 'whole') return false
  if (!connected(serverId)) {
    notify({ tag: noticeTag(key), tone: 'warning', title: NOT_CONNECTED })
    return false
  }
  if (buffer.mixed()) {
    const answer = await choose({
      title: '줄바꿈이 섞여 있어요',
      body: '저장하면 모든 줄이 LF로 맞춰져요',
      choices: [CANCEL, { id: 'save', label: 'LF로 맞춰 저장', variant: 'primary' }]
    })
    if (answer !== 'save' || !docOf(key)) return false
    buffer.agreeMixed()
  }

  const text = buffer.text()
  const version = buffer.version()
  const base = file.content.text
  let ticket = file.ticket
  let asAdmin = false
  patchDoc(key, { saving: true })
  closeNotices(noticeTag(key))
  for (;;) {
    const result = await api.files.save(serverId, path, ticket, text, ...(asAdmin ? [true] : []))
    if (!docOf(key)) return false
    if (!result.ok) {
      // 관리자 권한이 필요하다. 기억이 그사이 지워졌어도 다시 묻는다
      if (result.code === 'need-admin') {
        if (!(await askSave(serverId, { path: file.realPath ?? path, uid: file.uid, mode: file.mode })) || !docOf(key)) return false
        asAdmin = true
        continue
      }
      if (result.code === 'unknown') patchDoc(key, { unsure: { text, version } })
      // 여러 파일이 실패해도 어느 것인지 알 수 있게
      notify({ tag: noticeTag(key), tone: 'warning', title: `${nameOf(path)}: ${result.message}` })
      return false
    }
    const outcome = result.value
    if (outcome.kind === 'saved') {
      applySaved(key, outcome, text, version)
      return true
    }
    if (outcome.kind === 'conflict') {
      const answer = await askConflict(path, base, outcome)
      if (!docOf(key)) return false
      if (answer === 'overwrite') {
        ticket = outcome.ticket
        continue
      }
      patchDoc(key, { stale: 'changed', saving: false })
      if (answer === 'reload') await reloadDoc(serverId, path)
      return false
    }
    const answer = await choose({
      title: '서버에서 파일이 없어졌어요',
      body: `${nameOf(path)} 파일을 새로 만들까요?`,
      choices: [CANCEL, { id: 'create', label: '새로 만들기', variant: 'primary' }]
    })
    if (!docOf(key)) return false
    if (answer !== 'create') {
      patchDoc(key, { stale: 'gone' })
      return false
    }
    ticket = outcome.ticket
  }
}

const clock = (at: number): string => new Date(at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

function askConflict(path: string, base: string, outcome: Extract<SaveOutcome, { kind: 'conflict' }>): Promise<string> {
  const { current, changedAt } = outcome
  const when = changedAt > 0 ? `${clock(changedAt)}에 ` : ''
  return choose({
    title: '서버에서 파일이 바뀌었어요',
    body: `${nameOf(path)} 파일을 연 뒤 ${when}서버에서 내용이 바뀌었어요. 터미널이나 다른 사람이 고쳤을 수 있어요.`,
    changes: 'why' in current ? { why: current.why } : { diff: diffLines(base, current.text, fileDiffLimits) },
    note: 'why' in current ? '다시 불러오면 내가 고친 내용이 사라져요' : '덮어쓰면 서버에서 바뀐 내용이, 다시 불러오면 내가 고친 내용이 사라져요',
    choices: [
      CANCEL,
      { id: 'reload', label: '서버 내용 다시 불러오기' },
      // 지금 내용을 읽을 수 없으면 덮어쓸 번호가 없다
      ...('why' in current ? [] : [{ id: 'overwrite', label: '덮어쓰기', variant: 'danger' as const }])
    ]
  })
}

function applySaved(key: string, outcome: Extract<SaveOutcome, { kind: 'saved' }>, text: string, version: number): void {
  const file = docOf(key)?.file
  const buffer = buffers.get(key)
  if (!file || !buffer) return
  buffer.markSaved(version)
  const next: OpenedFile = {
    ...file,
    ticket: outcome.ticket,
    size: outcome.size,
    mode: outcome.mode,
    ...(outcome.uid !== undefined && { uid: outcome.uid }),
    eol: text.includes('\r\n') ? 'crlf' : 'lf',
    content: { kind: 'whole', text }
  }
  patchDoc(key, { file: next, dirty: buffer.isDirty(), stale: undefined, unsure: undefined })
  closeNotices(noticeTag(key))
}

/** [다시 읽기]. 고친 내용이 있으면 먼저 묻는다 */
export async function reloadWithAsk(serverId: string, path: string): Promise<void> {
  if (docOf(docKey(serverId, path))?.dirty) {
    const answer = await choose({
      title: '다시 읽을까요?',
      body: '고친 내용이 사라져요',
      choices: [CANCEL, { id: 'reload', label: '다시 읽기', variant: 'danger' }]
    })
    if (answer !== 'reload') return
  }
  await reloadDoc(serverId, path)
}

const checkedAt = new Map<string, number>()

/** 탭이나 앱으로 돌아올 때 크기와 고친 때만 본다. 저절로 바꾸지는 않는다 */
export async function checkDoc(serverId: string, path: string): Promise<void> {
  const key = docKey(serverId, path)
  const doc = docOf(key)
  if (!doc?.file || doc.saving || doc.reloading || !connected(serverId)) return
  if (Date.now() - (checkedAt.get(key) ?? 0) < fileCheckEveryMs) return
  checkedAt.set(key, Date.now())
  const { ticket } = doc.file
  const state = await api.files.check(serverId, path).catch(() => null)
  const now = docOf(key)
  if (!state || !now?.file || now.saving || now.file.ticket !== ticket) return
  patchDoc(key, { stale: state === 'same' ? undefined : state })
}

/** 앱이 방금 서버의 파일을 바꿨을 수 있다. 사이를 두지 않고 다시 견준다 */
export function recheckDoc(serverId: string, path: string): void {
  checkedAt.delete(docKey(serverId, path))
  void checkDoc(serverId, path)
}

/** 탭을 닫아도 되는가. 고친 내용이 있으면 묻고, 저장하지 못하면 닫지 않는다 */
export async function confirmCloseFile(serverId: string, path: string): Promise<boolean> {
  const key = docKey(serverId, path)
  if (!docOf(key)?.dirty || useData.getState().settings?.confirm.closeUnsaved === false) return true
  const answer = await choose({
    title: '저장할까요?',
    body: `${nameOf(path)}에 저장 안 한 고친 내용이 있어요`,
    choices: [CANCEL, { id: 'discard', label: '저장 안 하고 닫기', variant: 'danger-outline' }, { id: 'save', label: '저장하고 닫기', variant: 'primary' }]
  })
  if (answer === 'discard') return true
  if (answer !== 'save') return false
  return (await saveDoc(serverId, path)) && !docOf(key)?.dirty
}

// 저장이 끝났는지 몰랐던 것은 다시 연결되면 한 번 확인한다
useData.subscribe((data, before) => {
  if (data.statuses === before.statuses) return
  for (const [key, doc] of Object.entries(useDocs.getState().docs)) {
    const unsure = doc.unsure
    if (!unsure) continue
    const at = key.indexOf('\0')
    const serverId = key.slice(0, at)
    if (statusOf(data.statuses, serverId) !== 'connected' || statusOf(before.statuses, serverId) === 'connected') continue
    void api.files.settle(serverId, key.slice(at + 1)).then((outcome) => {
      if (outcome?.kind === 'saved' && docOf(key)?.unsure === unsure) applySaved(key, outcome, unsure.text, unsure.version)
    })
  }
})
