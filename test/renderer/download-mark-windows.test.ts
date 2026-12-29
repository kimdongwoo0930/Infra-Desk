// "인터넷에서 받음" 표시의 설정은 맥에만 있고, 다른 OS에서는 찾기에도 안 나온다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_SETTINGS } from '../../src/shared/config/settings'

Object.assign(globalThis, { window: { api: { os: 'windows' } } })
const { search, ITEMS } = (await import(`../../src/renderer/src/features/settings/${'items'}.ts`)) as {
  ITEMS: { id: string }[]
  search(query: string, context: object): { id: string }[]
}

test('Windows에는 없다', () => {
  assert.ok(!ITEMS.some((item) => item.id === 'markDownloads'))
  assert.deepEqual(search('인터넷에서 받음', { settings: DEFAULT_SETTINGS, servers: [], keys: [], usage: null, app: null }), [])
})
