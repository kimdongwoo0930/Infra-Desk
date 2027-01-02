// [띄우기]의 칸: 잠금이 지운 값은 보내지 않는다, 붙여넣은 값이 이름이 되지 않는다
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import { checkRun } from '../../src/shared/rules/runSpec'
import type { RunSpec } from '../../src/shared/models/containers'

const fake = 'export const api = globalThis.idrApi; export const features = {}; export const terminalSupport = null'
registerHooks({ resolve: (specifier, context, next) => (specifier === '@api-impl' ? { url: `data:text/javascript,${encodeURIComponent(fake)}`, shortCircuit: true } : next(specifier, context)) })

let lock: () => void = () => {}
const sent: RunSpec['env'][] = []
const answers: unknown[] = []
const agains: boolean[] = []
const draft = { at: 3, image: 'postgres:17', name: 'db', ports: [], mounts: [], env: ['POSTGRES_PASSWORD'], networks: [], restart: 'no', command: '', missing: [], check: { volumes: {}, folders: {} } }
;(globalThis as { idrApi?: unknown }).idrApi = {
  containers: {
    reviveList: async () => ({ files: [], removed: [] }),
    reviveFind: async () => ({ files: [], removed: [] }),
    reviveImages: async () => ({ state: 'ok', images: [], unnamed: 0 }),
    reviveForm: async () => ({ state: 'ok', draft }),
    reviveRun: async (_: string, __: number, spec: RunSpec, again: boolean) => (agains.push(again), sent.push(structuredClone(spec.env)), answers.shift()),
    onLocked: (cb: () => void) => ((lock = cb), () => {}),
    unlock: async () => ({ ok: true })
  },
  files: { sudoAsks: async () => ({ ok: true, value: { password: true, confirmed: false } }), unlockCancel: async () => {} }
}

// 이름을 끼워 넣어 가져온다. 타입 검사가 화면의 소스(@api-impl)까지 따라가지 않게
const load = (path: string): Promise<any> => import(`../../src/renderer/src/features/${path}.ts`)
const form = await load('containers/reviveOpen')
const rules = await load('containers/rules')
const { useSudo } = await load('sudo/ask')
const tick = (): Promise<unknown> => new Promise((resolve) => setTimeout(resolve, 20))

async function filled(): Promise<void> {
  sent.length = 0
  agains.length = 0
  form.openRevive('a')
  form.leaveForm('a')
  await form.openForm('a', 3, 'removed', 'db')
  form.editForm('a', { env: [{ name: 'POSTGRES_PASSWORD', value: 'pw-zz' }] })
}
const now = () => form.useRevive.getState().forms.a

test('비밀번호 창이 떠 있는 동안 잠기면 다시 보내지 않고 칸으로 돌아온다', async () => {
  await filled()
  answers.splice(0, 9, { state: 'password' }, { state: 'done', id: 'f'.repeat(64) })
  const submitted = form.submitForm('a', () => {})
  await tick()
  lock()
  useSudo.getState().asking.done(true)
  await submitted
  // 처음 보낸 것 하나뿐이고, 값 없이 다시 보내지 않았다
  assert.equal(sent.length, 1)
  assert.equal(now().sending, false)
  assert.match(now().errors['env.0'], /값을 지웠어요/)
})

test('잠긴 뒤의 [띄우기]는 지운 줄을 다시 채우거나 지울 때까지 보내지 않는다', async () => {
  await filled()
  answers.splice(0, 9, { state: 'done', id: 'f'.repeat(64) })
  lock()
  assert.deepEqual(now().spec.env, [{ name: 'POSTGRES_PASSWORD', value: '', wiped: true }])
  await form.submitForm('a', () => {})
  await form.submitForm('a', () => {})
  assert.equal(sent.length, 0)
  assert.equal(now().attempt, 2)
  assert.match(now().errors['env.0'], /값을 지웠어요/)
  form.editForm('a', { env: [{ ...now().spec.env[0], value: 'again' }] })
  await form.submitForm('a', () => {})
  // 화면의 표시는 보내지 않는다
  assert.deepEqual(sent, [[{ name: 'POSTGRES_PASSWORD', value: 'again' }]])
})

test('붙여넣기 칸의 글도 잠금이 지우고, 화면을 다시 열어도 칸은 그대로다', async () => {
  await filled()
  form.setPaste('a', 'A=secret')
  form.closeRevive('a')
  form.openRevive('a')
  assert.deepEqual([now().paste, now().spec.env[0].value], ['A=secret', 'pw-zz'])
  lock()
  assert.deepEqual([now().paste, now().pasteWiped], ['', true])
  assert.doesNotMatch(JSON.stringify(now()), /secret|pw-zz/)
})

test('붙여넣은 값은 이름이 되지 않는다. 뺀 줄은 번호만', () => {
  const key = 'KEY=-----BEGIN PRIVATE KEY-----\nMIIEvQ/fake+line\nFAKEtailFAKEtail12==\n-----END PRIVATE KEY-----'
  assert.deepEqual(rules.envLines(key), { env: [], bad: [1, 2, 3, 4] })
  assert.deepEqual(rules.envLines('FAKEvalueFAKEvalue00=='), { env: [], bad: [1] })
  assert.deepEqual(rules.envLines(`${'A'.repeat(70)}=`), { env: [], bad: [1] })
  assert.deepEqual(rules.envLines('log.level=1\nmy-key=2').env.map((one: { name: string }) => one.name), ['log.level', 'my-key'])
  assert.doesNotMatch(rules.skippedText([1, 2]), /FAKE/)
  const spec: RunSpec = { name: 'web', ports: [], mounts: [], env: [{ name: 'FAKE/secret==', value: '' }, { name: 'B'.repeat(65), value: '' }, { name: 'a.b-c', value: '' }], networks: [], restart: 'no', command: '' }
  assert.deepEqual(Object.keys(checkRun(spec)), ['env.0', 'env.1'])
})

test('바로 꺼지면 칸과 값을 두고, 다음에는 지우고 다시 띄운다', async () => {
  await filled()
  answers.splice(0, 9, { state: 'exited', id: 'e'.repeat(64) }, { state: 'done', id: 'f'.repeat(64) })
  await form.submitForm('a', () => {})
  assert.deepEqual([now().crashed, now().sending, now().spec.env[0].value], ['e'.repeat(64), false, 'pw-zz'])
  form.closeRevive('a')
  form.openRevive('a')
  assert.equal(now().crashed, 'e'.repeat(64))
  await form.submitForm('a', () => {})
  assert.deepEqual(agains, [false, true])
  assert.equal(now(), undefined)
})

test('docker가 말한 칸의 까닭은 그 칸에', async () => {
  await filled()
  answers.splice(0, 9, { state: 'failed', message: '서버의 80번 포트를 이미 쓰고 있어요', errors: { 'port.0': '서버의 80번 포트를 이미 쓰고 있어요' } })
  await form.submitForm('a', () => {})
  assert.deepEqual([now().errors, now().message, now().attempt], [{ 'port.0': '서버의 80번 포트를 이미 쓰고 있어요' }, undefined, 1])
})

test('붙여넣기는 compose의 .env처럼: 따옴표, 주석, export. 여러 줄 값은 번호만 빼고 알린다', () => {
  const got = rules.envLines('export A="hello world"\nB=abc   # 주석\nC=\'x # y\'\nD="a \\"q\\" b" # c\nE=a#b\nF=abc==\nG="first\nsecret-tail"\nH=1')
  assert.deepEqual(got.env.map((one: { name: string; value: string }) => [one.name, one.value]), [['A', 'hello world'], ['B', 'abc'], ['C', 'x # y'], ['D', 'a "q" b'], ['E', 'a#b'], ['F', 'abc=='], ['H', '1']])
  assert.deepEqual(got.bad, [7, 8])
})

test('한 줄 칸에 여러 줄을 붙이면 넣지 않았다고 한다', async () => {
  await filled()
  form.refuseLines('a', 0)
  assert.equal(now().errors['env.0'], '여러 줄 값은 넣을 수 없어요')
  assert.equal(now().spec.env[0].value, 'pw-zz')
})

test('띄우려는 사이 이미지가 사라졌으면 값을 둔 채 이미지 줄에 받기가 나오게 한다', async () => {
  await filled()
  const api = (globalThis as { idrApi?: any }).idrApi.containers
  const read = api.reviveForm
  api.reviveForm = async () => ({ state: 'ok', draft: { ...draft, check: { imageMissing: true, volumes: {}, folders: {} } } })
  answers.splice(0, 9, { state: 'failed', message: '이미지가 서버에 없어요', imageMissing: true })
  await form.submitForm('a', () => {})
  await tick()
  api.reviveForm = read
  assert.equal(now().draft.check.imageMissing, true)
  assert.equal(now().message, undefined, '아래 단추 옆에는 적지 않는다')
  assert.equal(now().spec.env[0].value, 'pw-zz')
  assert.equal(now().sending, false)
})
