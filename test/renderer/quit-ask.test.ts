// 끄기 전의 창: 저장 안 한 파일을 먼저, 그다음 전송. 고른 것에 따라 main에 보내는 답
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import type { QuitReason } from '../../src/shared/bridge/quit'
import type { Transfer } from '../../src/shared/models/transfer'

const answers: string[] = []
let asked = (_reason: QuitReason): void => {}
Object.assign(globalThis, {
  window: { api: { os: 'windows', unsaved: () => {}, answerQuit: (answer: string) => void answers.push(answer), onQuitAsk: (cb: (reason: QuitReason) => void) => ((asked = cb), () => {}) } }
})
const api = 'export const api = { transfers: {}, files: {}, groups: {}, settings: {} }; export const terminalSupport = null; export const features = {}'
registerHooks({
  resolve: (specifier, context, next) => (specifier === '@api-impl' ? { url: `data:text/javascript,${encodeURIComponent(api)}`, shortCircuit: true } : next(specifier, context))
})

const load = (name: string) => import(`../../src/renderer/src/${name}.ts`)
interface Asked {
  title: string
  body: string
  choices: { label: string; id: string; variant?: string }[]
  answer(id: string): void
}
const { watchQuit } = (await load('features/quit/watch')) as { watchQuit(): () => void }
const { useAsk } = (await load('features/editor/ask')) as { useAsk: { getState(): { asking: Asked | null } } }
const { useTransfers } = (await load('features/transfer/store')) as { useTransfers: { setState(next: { rows: Transfer[] }): void } }
const { useDocs } = (await load('features/editor/store')) as { useDocs: { setState(next: { docs: Record<string, { dirty: boolean }> }): void } }
watchQuit()

const row = (more: Partial<Transfer> = {}): Transfer => ({ id: 1, serverId: 's', direction: 'upload', name: 'a', isFolder: false, files: 1, filesDone: 0, bytes: 1, bytesDone: 0, state: 'running', ...more })
const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
async function ask(reason: QuitReason): Promise<Asked | null> {
  answers.length = 0
  asked(reason)
  await tick()
  return useAsk.getState().asking
}
async function pick(id: string): Promise<Asked | null> {
  useAsk.getState().asking!.answer(id)
  await tick()
  return useAsk.getState().asking
}

test('눌러야 하는 멈춤과 물음, 끝난 것뿐이면 묻지 않고 끈다', async () => {
  useTransfers.setState({ rows: [row({ state: 'paused' }), row({ state: 'asking' }), row({ state: 'done' }), row({ state: 'stopped' })] })
  assert.equal(await ask('quit'), null)
  assert.deepEqual(answers, ['seen', 'proceed'])
})

test('전송이 남았으면 세 단추로 묻는다. 창을 닫는 Windows도 "끄기"', async () => {
  useTransfers.setState({ rows: [row(), row({ state: 'paused', auto: true }), row({ direction: 'download', state: 'waiting' })] })
  for (const [id, answer] of [['cancel', 'cancel'], ['stop', 'proceed'], ['wait', 'later']] as const) {
    const dialog = (await ask('close'))!
    assert.deepEqual([dialog.title, dialog.body], ['전송이 아직 끝나지 않았어요', '업로드 2개와 다운로드 1개가 남았어요. 멈추고 꺼도 다음에 이어서 할 수 있어요'])
    assert.deepEqual(dialog.choices.map((choice) => [choice.label, choice.variant]), [['취소', undefined], ['멈추고 끄기', undefined], ['전송 끝나면 끄기', 'primary']])
    await pick(id)
    assert.deepEqual(answers, ['seen', answer])
  }
})

test('저장 안 한 파일을 먼저 묻고 그다음에 전송. 로그아웃은 전송을 묻지 않는다', async () => {
  useDocs.setState({ docs: { 's\0/a.txt': { dirty: true } } })
  useTransfers.setState({ rows: [row()] })
  const files = (await ask('quit'))!
  assert.deepEqual([files.title, files.body], ['저장 안 한 파일이 있어요', '끄면 고친 내용이 사라져요'])
  const transfers = (await pick('discard'))!
  assert.equal(transfers.title, '전송이 아직 끝나지 않았어요')
  await pick('wait')
  assert.deepEqual(answers, ['seen', 'later'])

  await ask('logout')
  assert.equal(await pick('discard'), null)
  assert.deepEqual(answers, ['seen', 'proceed'])

  // 저장 안 한 것을 취소하면 전송은 묻지 않는다
  await ask('quit')
  assert.equal(await pick('cancel'), null)
  assert.deepEqual(answers, ['seen', 'cancel'])
  useDocs.setState({ docs: {} })
})

test('저장 안 한 파일을 묻는 동안 전송이 끝나거나 실패하면, 잘 끝난 때만 바로 끈다', async () => {
  useDocs.setState({ docs: { 's\0/a.txt': { dirty: true } } })
  for (const [state, answer] of [['done', 'proceed'], ['stopped', 'later'], ['asking', 'later']] as const) {
    useTransfers.setState({ rows: [row()] })
    await ask('quit')
    useTransfers.setState({ rows: [row({ state })] })
    assert.equal(await pick('discard'), null)
    assert.deepEqual(answers, ['seen', answer])
  }
  useDocs.setState({ docs: {} })
})

test('첫 창이 떠 있는 동안 전송만 끝나면, 그때 도는 복사·삭제를 다음 창으로 묻는다', async () => {
  const { useWork } = (await load('features/files/store')) as { useWork: { setState(next: { pasting: Record<string, boolean>; removing: Record<string, boolean> }): void } }
  useDocs.setState({ docs: { 's\0/a.txt': { dirty: true } } })
  for (const [picked, answer] of [['stop', 'proceed'], ['cancel', 'cancel']] as const) {
    useTransfers.setState({ rows: [row()] })
    useWork.setState({ pasting: { s: true }, removing: {} })
    await ask('quit')
    useTransfers.setState({ rows: [row({ state: 'done' })] })
    const next = await pick('discard')
    assert.equal(next?.title, '앱을 끌까요?')
    assert.match(next!.body, /복사하는 중이에요/)
    assert.equal(await pick(picked), null)
    assert.deepEqual(answers, ['seen', answer])
  }
  useWork.setState({ pasting: {}, removing: {} })
  useDocs.setState({ docs: {} })
})
