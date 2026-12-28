// 저장의 화면 상태: 저장 중에 또 누르기, 다툼, 저장이 끝났는지 모를 때, 닫기. model은 가짜, api도 가짜
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import type { OpenedFile, Result, SaveOutcome } from '../../src/shared/models'

const saves: { ticket: number; text: string; answer: (result: Result<SaveOutcome>) => void }[] = []
let settled: SaveOutcome | null = null
Object.assign(globalThis, {
  practiceFiles: {
    read: async () => ({ ok: true, value: opened('from server') }),
    save: (_id: string, _path: string, ticket: number, text: string) => new Promise((answer) => saves.push({ ticket, text, answer: answer as (result: Result<SaveOutcome>) => void })),
    settle: async () => settled,
    check: async () => 'changed',
    drop: async () => {}
  }
})
const api = `export const api = { files: globalThis.practiceFiles, groups: {} }; export const terminalSupport = null; export const features = { files: true }`
registerHooks({
  resolve: (specifier, context, next) => (specifier === '@api-impl' ? { url: `data:text/javascript,${encodeURIComponent(api)}`, shortCircuit: true } : next(specifier, context))
})

const opened = (text: string, eol: OpenedFile['eol'] = 'lf'): OpenedFile => ({ ticket: 1, size: text.length, mode: 0o100644, bom: false, eol, content: { kind: 'whole', text } })

// 이름을 끼워 넣어 가져온다. 타입 검사가 화면의 소스(@api-impl)까지 따라가지 않게
const load = (name: string): Promise<any> => import(`../../src/renderer/src/${name}.ts`)
const { useDocs, docKey, dropDoc, loadDoc, touched, reloadDoc } = await load('features/editor/store')
const { saveDoc, confirmCloseFile, checkDoc } = await load('features/editor/save')
const { buffers } = await load('features/editor/buffers')
const { useAsk } = await load('features/editor/ask')
const { useData } = await load('stores/data')
const { setNotifier } = await load('stores/notices')

const notices: string[] = []
setNotifier((notice: { title: string }) => void notices.push(notice.title), () => {})

const settle = () => new Promise((done) => setTimeout(done, 0))
const key = docKey('s', '/f')
const doc = () => useDocs.getState().docs[key]
const online = (status: string) => useData.setState({ statuses: { s: { kind: status } } })

/** 가짜 model: 글을 바꿀 때마다 번호가 오른다 */
async function start(mixed = false) {
  dropDoc('s', '/f')
  saves.length = 0
  notices.length = 0
  online('connected')
  await loadDoc('s', '/f')
  const model = { text: 'from server', version: 1, saved: 1, mixed }
  buffers.set(key, {
    text: () => model.text,
    version: () => model.version,
    markSaved: (v: number) => void (model.saved = v),
    isDirty: () => model.version !== model.saved,
    mixed: () => model.mixed,
    agreeMixed: () => void (model.mixed = false),
    dispose: () => {}
  })
  return (text: string) => {
    model.text = text
    model.version++
    touched(key)
  }
}
const saved = (ticket: number): Result<SaveOutcome> => ({ ok: true, value: { kind: 'saved', ticket, size: 1, mode: 0o100644 } })
const asked = () => useAsk.getState().asking
async function pick(id: string): Promise<void> {
  await settle()
  asked().answer(id)
  await settle()
}

test('저장 중에 또 누르면 끝난 뒤 마지막 글로 한 번만', async () => {
  const type = await start()
  type('one')
  const first = saveDoc('s', '/f')
  await settle()
  type('two')
  void saveDoc('s', '/f')
  type('three')
  void saveDoc('s', '/f')
  assert.equal(saves.length, 1)
  saves[0]!.answer(saved(2))
  await settle()
  assert.deepEqual(saves.map((s) => [s.ticket, s.text]), [[1, 'one'], [2, 'three']])
  saves[1]!.answer(saved(3))
  assert.equal(await first, true)
  assert.equal(doc().dirty, false)
  assert.equal(doc().saving, false)
  assert.equal(doc().file.content.text, 'three')
})

test('저장 중에 친 것은 다시 저장 안 됨', async () => {
  const type = await start()
  type('one')
  const done = saveDoc('s', '/f')
  await settle()
  type('two')
  saves[0]!.answer(saved(2))
  assert.equal(await done, true)
  assert.equal(doc().dirty, true)
  assert.equal(saves.length, 1)
})

test('다툼: 덮어쓰기는 본 것의 번호로, 그사이 또 바뀌면 다시 묻는다', async () => {
  const type = await start()
  type('mine')
  const done = saveDoc('s', '/f')
  await settle()
  const conflict = (ticket: number): Result<SaveOutcome> => ({ ok: true, value: { kind: 'conflict', ticket, changedAt: 0, current: { text: 'theirs' } } })
  saves[0]!.answer(conflict(7))
  await pick('overwrite')
  saves[1]!.answer(conflict(8))
  await pick('cancel')
  assert.equal(await done, false)
  assert.deepEqual(saves.map((s) => s.ticket), [1, 7])
  assert.equal(doc().dirty, true)
  assert.equal(doc().stale, 'changed')
})

test('다툼에서 다시 불러오면 고친 것을 버리고 서버의 것', async () => {
  const type = await start()
  type('mine')
  const done = saveDoc('s', '/f')
  await settle()
  saves[0]!.answer({ ok: true, value: { kind: 'conflict', ticket: 7, changedAt: 0, current: { why: 'not-text' } } })
  await settle()
  assert.deepEqual(asked().choices.map((c: { id: string }) => c.id), ['cancel', 'reload'])
  await pick('reload')
  assert.equal(await done, false)
  assert.equal(doc().dirty, false)
  assert.equal(doc().revision, 1)
})

test('저장이 끝났는지 모르면 ●가 남고, 다시 연결되면 한 번 확인해서 지운다', async () => {
  const type = await start()
  type('mine')
  const done = saveDoc('s', '/f')
  await settle()
  saves[0]!.answer({ ok: false, code: 'unknown', message: '확인하지 못했어요' })
  assert.equal(await done, false)
  assert.equal(doc().dirty, true)
  assert.deepEqual(notices, ['f: 확인하지 못했어요'])
  settled = { kind: 'saved', ticket: 9, size: 4, mode: 0o100644 }
  online('unreachable')
  online('connected')
  await settle()
  assert.equal(doc().dirty, false)
  assert.equal(doc().file.ticket, 9)
  settled = null
})

test('끊긴 동안은 보내지 않는다', async () => {
  const type = await start()
  type('mine')
  online('unreachable')
  assert.equal(await saveDoc('s', '/f'), false)
  assert.equal(saves.length, 0)
  assert.equal(doc().dirty, true)
})

test('섞인 줄바꿈은 처음 저장할 때 한 번 묻는다', async () => {
  const type = await start(true)
  type('a')
  let done = saveDoc('s', '/f')
  await pick('cancel')
  assert.equal(await done, false)
  assert.equal(saves.length, 0)
  done = saveDoc('s', '/f')
  await pick('save')
  saves[0]!.answer(saved(2))
  assert.equal(await done, true)
  type('b')
  done = saveDoc('s', '/f')
  await settle()
  assert.equal(asked(), null)
  saves[1]!.answer(saved(3))
  await done
})

test('닫기: 저장이 실패하면 닫지 않고, 설정을 끄면 묻지 않는다', async () => {
  const type = await start()
  type('mine')
  const closing = confirmCloseFile('s', '/f')
  await pick('save')
  saves[0]!.answer({ ok: false, code: 'permission', message: '권한이 없어요' })
  assert.equal(await closing, false)
  useData.setState({ settings: { confirm: { closeUnsaved: false } } })
  assert.equal(await confirmCloseFile('s', '/f'), true)
  useData.setState({ settings: undefined })
})

test('저장 중에 문서를 버리면 온 답은 버린다', async () => {
  const type = await start()
  type('mine')
  const done = saveDoc('s', '/f')
  await settle()
  dropDoc('s', '/f')
  saves[0]!.answer(saved(2))
  assert.equal(await done, false)
  assert.equal(doc(), undefined)
})

test('돌아왔을 때 바뀌었으면 알리기만 하고 내용은 그대로', async () => {
  await start()
  await checkDoc('s', '/f')
  assert.equal(doc().stale, 'changed')
  assert.equal(doc().file.content.text, 'from server')
  await reloadDoc('s', '/f')
  assert.equal(doc().stale, undefined)
})
