// 추천 목록: 지금 파일의 낱말과 형식별 이름
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { suggestions, typedWord } from '../../src/renderer/src/features/editor/suggest'
import { commonWords } from '../../src/renderer/src/features/editor/monaco/words'

const LIMITS = { min: 2, max: 100 }

test('치고 있는 낱말. 한글은 보지 않는다', () => {
  assert.equal(typedWord('  restart: unless-st'), 'unless-st')
  assert.equal(typedWord('안녕'), '')
  assert.equal(typedWord('안녕ab'), 'ab')
  // 긴 줄은 커서 앞의 200자만 본다
  assert.equal(typedWord('a'.repeat(100_000)).length, 200)
})

test('두 글자부터, 치고 있는 것은 빼고, 있는 낱말은 한 번씩', () => {
  assert.deepEqual(suggestions('alpha alpha al', 'a', [], LIMITS), [])
  assert.deepEqual(suggestions('alpha alpha al', 'al', [], LIMITS).map((s) => s.word), ['alpha'])
  // 파일에 같은 낱말이 또 있으면 남는다
  assert.deepEqual(suggestions('image image', 'image', [], LIMITS).map((s) => s.word), ['image'])
  assert.deepEqual(suggestions('image', 'im', ['image'], LIMITS), [{ word: 'image', common: true }])
})

test('형식은 파일 이름으로 가린다', () => {
  assert.ok(commonWords('/a/docker-compose.prod.yml').includes('unless-stopped'))
  assert.ok(commonWords('/a/compose.yaml.bak').includes('services'))
  assert.ok(commonWords('/a/Dockerfile').includes('ENTRYPOINT'))
  assert.ok(commonWords('/etc/nginx/sites-available/example.com').includes('proxy_pass'))
  assert.ok(commonWords('/etc/systemd/system/a.service').includes('ExecStart'))
  for (const path of ['/a/.env', '/a/app.yml', '/a/notes.txt']) assert.deepEqual(commonWords(path), [], path)
})
