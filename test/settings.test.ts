import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Problem } from '../src/main/store/jsonDoc'
import { SettingsStore } from '../src/main/store/settingsStore'
import { DEFAULT_SETTINGS } from '../src/shared/models/settings'
import { tempDir } from './temp'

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

test('옮길 것이 없으면 쓰지 않고, 읽지 못하면 알린다', async () => {
  const dir = tempDir()
  const { store, problems } = open(dir)
  await store.importLegacy(null)
  assert.equal(existsSync(join(dir, 'settings.json')), false)
  await store.importLegacy('{broken')
  await store.importLegacy('{"version":9}')
  assert.equal(problems.length, 2)
  assert.equal(existsSync(join(dir, 'settings.json')), false)
})

test('settings.json 옛 형식은 백업 뒤 바꾸고, 깨졌으면 옮긴다', () => {
  const dir = tempDir()
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ ...DEFAULT_SETTINGS, version: 1 }))
  assert.equal(open(dir).problems.length, 0)
  assert.equal(file(dir).version, 2)
  assert.equal(existsSync(join(dir, 'settings.json.v1.backup')), true)

  writeFileSync(join(dir, 'settings.json'), '{')
  const { store, problems } = open(dir)
  assert.equal(problems.length, 1)
  assert.deepEqual(store.get(), DEFAULT_SETTINGS)
})
