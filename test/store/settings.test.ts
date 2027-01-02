import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Problem } from '../../src/main/store/jsonDoc'
import { SettingsStore } from '../../src/main/store/settingsStore'
import { DEFAULT_SETTINGS } from '../../src/shared/config/settings'
import { tempDir } from '../helpers/temp'

function open(dir: string) {
  const problems: Problem[] = []
  const store = new SettingsStore(dir)
  store.load((p) => problems.push(p))
  return { store, problems }
}

const file = (dir: string) => JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))

test('처음에는 기본값이고 파일을 만들지 않는다', () => {
  const dir = tempDir()
  assert.deepEqual(open(dir).store.get(), DEFAULT_SETTINGS)
  assert.equal(existsSync(join(dir, 'settings.json')), false)
})

test('바꾸면 저장되고 다시 열어도 같다', async () => {
  const dir = tempDir()
  await open(dir).store.update({ general: { theme: 'light' }, terminal: { fontSizePx: 15 } })
  const after = open(dir).store.get()
  assert.equal(after.general.theme, 'light')
  assert.equal(after.terminal.fontSizePx, 15)
})

test('범위 밖의 숫자, 틀린 형식, 모르는 값은 저장하지 않는다', async () => {
  const dir = tempDir()
  const { store } = open(dir)
  for (const patch of [
    { terminal: { fontSizePx: 9 } },
    { terminal: { fontSizePx: 25 } },
    { monitoring: { keepDays: 1.5 } },
    { monitoring: { keepDays: '7' } },
    { monitoring: { cpuCheckPercent: 49 } },
    { monitoring: { memoryCheckPercent: 100 } },
    { monitoring: { diskCheckPercent: 90.5 } },
    { general: { theme: 'sepia' } },
    { general: { updateCheckHours: 2 } },
    { general: null },
    { files: { downloadDir: 'x'.repeat(2000) } }
  ]) {
    assert.deepEqual(await store.update(patch), DEFAULT_SETTINGS, JSON.stringify(patch).slice(0, 80))
  }
  assert.equal(existsSync(join(dir, 'settings.json')), false)
})

test('__proto__와 모르는 필드는 버린다', async () => {
  const dir = tempDir()
  const { store } = open(dir)
  await store.update(
    JSON.parse('{"__proto__":{"polluted":1},"general":{"__proto__":{"theme":"x"},"theme":"dark","extra":1},"constructor":2}')
  )
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined)
  assert.equal(store.get().general.theme, 'dark')
  assert.deepEqual(Object.keys(file(dir).general).sort(), Object.keys(DEFAULT_SETTINGS.general).sort())
  assert.equal(Object.hasOwn(file(dir), 'constructor'), false)
})

test('theme.json의 테마를 잇고, 저장한 뒤에는 settings.json이 대신한다', async () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'theme.json'), '{"version":1,"theme":"light"}')
  const { store } = open(dir)
  assert.equal(store.get().general.theme, 'light')
  await store.update({ terminal: { fontSizePx: 14 } })
  assert.equal(file(dir).general.theme, 'light')
  assert.equal(existsSync(join(dir, 'theme.json')), false)
})

test('화면에 있던 설정을 처음 한 번 옮긴다', async () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'theme.json'), '{"version":1,"theme":"dark"}')
  const legacy = structuredClone(DEFAULT_SETTINGS)
  legacy.general.theme = 'light'
  legacy.general.leftWidth = 320
  legacy.monitoring.keepDays = 30
  const { store } = open(dir)
  await store.importLegacy(JSON.stringify(legacy))
  assert.deepEqual(open(dir).store.get(), legacy)
  // 두 번째는 무시한다
  const again = open(dir).store
  await again.importLegacy(JSON.stringify(DEFAULT_SETTINGS))
  assert.deepEqual(again.get(), legacy)
})

test('옛 형식(1)과 범위 밖의 값은 살릴 수 있는 만큼 살린다', async () => {
  const dir = tempDir()
  const { version: _v, ...rest } = structuredClone(DEFAULT_SETTINGS)
  const { leftWidth: _l, rightWidth: _r, ...general } = rest.general
  const { store } = open(dir)
  await store.importLegacy(
    JSON.stringify({
      version: 1,
      ...rest,
      general: { ...general, theme: null },
      terminal: { ...rest.terminal, fontSizePx: 99 }
    })
  )
  const after = store.get()
  assert.equal(after.general.theme, null)
  assert.equal(after.general.leftWidth, 240)
  assert.equal(after.terminal.fontSizePx, 24)
})

test('옮길 것이 없으면 쓰지 않고, 읽지 못하면 한 번만 알린다', async () => {
  const dir = tempDir()
  const { store, problems } = open(dir)
  assert.equal(await store.importLegacy(null), false)
  assert.equal(existsSync(join(dir, 'settings.json')), false)
  assert.equal(await store.importLegacy('{broken'), true)
  await store.importLegacy('{"version":9}')
  assert.equal(problems.length, 1)
  assert.equal(existsSync(join(dir, 'settings.json')), false)
})

test('settings.json 옛 형식은 백업 뒤 바꾸고, 깨졌으면 옮긴다', () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ...DEFAULT_SETTINGS, version: 1 }))
  assert.equal(open(dir).problems.length, 0)
  assert.equal(file(dir).version, 8)
  assert.equal(existsSync(join(dir, 'settings.json.v1.backup')), true)

  writeFileSync(join(dir, 'settings.json'), '{')
  const { store, problems } = open(dir)
  assert.equal(problems.length, 1)
  assert.match(problems[0]!.body, /기본값으로 시작해요.*settings\.json으로 바꿔/)
  // 첫 실행 화면이 나오지 않게 테마가 정해지고, 기본값을 적어야 한다
  assert.equal(store.get().general.theme, 'dark')
  assert.equal(store.needsWrite, true)
})

test('settings.json을 읽지 못해도 옛 설정을 다시 옮기지 않고, 첫 실행 화면도 없다', async () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'settings.json'), '{')
  const first = open(dir).store
  assert.equal(await first.importLegacy(JSON.stringify(DEFAULT_SETTINGS)), true)
  assert.equal(existsSync(join(dir, 'settings.json')), false)
  // 기본값을 적기 전에 꺼졌어도, 옮겨 둔 파일이 있으면 처음 쓰는 사람이 아니다
  const second = open(dir)
  assert.equal(second.store.get().general.theme, 'dark')
  await second.store.importLegacy(JSON.stringify({ ...DEFAULT_SETTINGS, terminal: { ...DEFAULT_SETTINGS.terminal, fontSizePx: 18 } }))
  assert.equal(second.store.get().terminal.fontSizePx, DEFAULT_SETTINGS.terminal.fontSizePx)
  assert.equal(second.problems.length, 0)

  // 읽을 수 없으면 옛 설정은 그대로 두라고 한다
  const locked = tempDir()
  mkdirSync(join(locked, 'settings.json'))
  const blocked = open(locked).store
  assert.equal(blocked.get().general.theme, 'dark')
  assert.equal(await blocked.importLegacy(JSON.stringify(DEFAULT_SETTINGS)), false)
})

test('연결 신호 간격이 없던 파일은 기본값으로 채우고 다른 값은 그대로다. 바꾸기 전 파일을 남긴다', () => {
  const dir = tempDir()
  const { keepaliveSec: _new, ...servers } = DEFAULT_SETTINGS.servers
  const old = {
    ...DEFAULT_SETTINGS,
    version: 2,
    general: { ...DEFAULT_SETTINGS.general, theme: 'light', leftWidth: 333 },
    servers: { ...servers, checkTimeoutSec: 25, retryMaxMin: 40 },
    data: { keepLogDays: 90 }
  }
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(old))
  const { store, problems } = open(dir)
  assert.equal(problems.length, 0)
  assert.deepEqual(store.get(), { ...old, version: 8, servers: { ...old.servers, keepaliveSec: 30 } })
  assert.equal(file(dir).servers.keepaliveSec, 30)
  assert.equal(JSON.parse(readFileSync(join(dir, 'settings.json.v2.backup'), 'utf8')).version, 2)
})

test('0.0.3의 설정 파일을 열면 받은 파일의 표시만 켠 채로 더해지고 다른 값은 모두 남는다. 바꾸기 전 파일을 남긴다', () => {
  const dir = tempDir()
  // 0.0.3이 적는 모양 그대로, 모두 기본값이 아닌 값
  const old = {
    version: 3,
    general: { theme: 'light', leftPanel: false, rightPanel: false, leftWidth: 333, rightWidth: 444, restoreSession: false, updateCheckHours: 12 },
    servers: { checkTimeoutSec: 25, idleCloseMin: 9, retryMaxMin: 40, keepaliveSec: 90 },
    terminal: { fontSizePx: 18, useTmux: false, cleanupHours: 48, suggestTmux: false },
    files: { showHidden: false, editMaxMB: 33, downloadDir: '/tmp/받는 곳', onSameName: 'rename' },
    monitoring: { normalMin: 3, watchingSec: 9, keepDays: 30 },
    containers: { refreshSec: 9, logLines: 900, maskEnv: false },
    confirm: { closeTerminal: false, closeUnsaved: false, stopContainer: false, composeRedeploy: false },
    data: { keepLogDays: 90 }
  }
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(old))
  const { store, problems } = open(dir)
  assert.equal(problems.length, 0)
  const now = { ...old, version: 8, containers: { ...old.containers, view: 'list' }, general: { ...old.general, homeView: 'table' }, files: { ...old.files, markDownloads: true }, monitoring: { ...old.monitoring, cpuCheckPercent: 90, memoryCheckPercent: 90, diskCheckPercent: 90 } }
  assert.deepEqual(store.get(), now)
  assert.deepEqual(file(dir), now)
  assert.equal(JSON.parse(readFileSync(join(dir, 'settings.json.v3.backup'), 'utf8')).version, 3)
})

test('연결 신호 간격은 10초에서 300초', async () => {
  const { store } = open(tempDir())
  for (const [value, kept] of [[9, 30], [301, 30], [10, 10], [300, 300]] as const) {
    await store.update({ servers: { keepaliveSec: 30 } })
    assert.equal((await store.update({ servers: { keepaliveSec: value } })).servers.keepaliveSec, kept)
  }
})

test('"확인할 것"의 선이 없던 4 파일은 90으로 채우고 바꾸기 전 파일을 남긴다', () => {
  const dir = tempDir()
  const { cpuCheckPercent: _c, memoryCheckPercent: _m, diskCheckPercent: _d, ...monitoring } = DEFAULT_SETTINGS.monitoring
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ...DEFAULT_SETTINGS, version: 4, monitoring: { ...monitoring, keepDays: 30 } }))
  const { store, problems } = open(dir)
  assert.equal(problems.length, 0)
  assert.deepEqual(store.get().monitoring, { ...DEFAULT_SETTINGS.monitoring, keepDays: 30 })
  assert.equal(existsSync(join(dir, 'settings.json.v4.backup')), true)
})

test('홈을 보는 방식이 없던 5 파일은 표로 채우고, 고른 것은 다시 켜도 남는다. "하던 화면 이어가기"를 꺼도 같다', async () => {
  const dir = tempDir()
  const { homeView: _new, ...general } = DEFAULT_SETTINGS.general
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ...DEFAULT_SETTINGS, version: 5, general: { ...general, theme: 'light' } }))
  const { store, problems } = open(dir)
  assert.equal(problems.length, 0)
  assert.deepEqual([store.get().general.homeView, store.get().general.theme], ['table', 'light'])
  assert.equal(existsSync(join(dir, 'settings.json.v5.backup')), true)
  await store.update({ general: { homeView: 'cards', restoreSession: false } })
  await store.update({ general: { homeView: 'grid' } })
  assert.equal(open(dir).store.get().general.homeView, 'cards')
})

test('컨테이너를 보는 방식이 없던 6 파일은 목록으로 채우고 바꾸기 전 파일을 남긴다. 고른 것은 다시 켜도 남는다', async () => {
  const dir = tempDir()
  const { view: _new, ...containers } = DEFAULT_SETTINGS.containers
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ...DEFAULT_SETTINGS, version: 6, containers: { ...containers, refreshSec: 9 } }))
  const { store } = open(dir)
  assert.deepEqual([store.get().containers.view, store.get().containers.refreshSec], ['list', 9])
  await store.persist()
  assert.equal(JSON.parse(readFileSync(join(dir, 'settings.json.v6.backup'), 'utf8')).version, 6)
  await store.update({ containers: { view: 'cards' } })
  await store.update({ containers: { view: 'grid' } })
  assert.equal(open(dir).store.get().containers.view, 'cards')
})

test('판으로 보기가 없던 7 파일은 그대로 읽고 바꾸기 전 파일을 남긴다. 판을 고르면 다시 켜도 남는다', async () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ...DEFAULT_SETTINGS, version: 7, containers: { ...DEFAULT_SETTINGS.containers, view: 'cards' } }))
  const { store } = open(dir)
  assert.equal(store.get().containers.view, 'cards')
  await store.persist()
  assert.equal(JSON.parse(readFileSync(join(dir, 'settings.json.v7.backup'), 'utf8')).version, 7)
  await store.update({ containers: { view: 'board' } })
  assert.equal(open(dir).store.get().containers.view, 'board')
})
