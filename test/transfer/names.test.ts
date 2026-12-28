// 이름만으로 main이 멈추지 않는지: 같은 이름이 되는 것과 긴 이름이 아주 많을 때
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { test } from 'node:test'
import { planNames, type Node, type Place } from '../../src/main/ssh/transfer/names'
import { freeLocalName, localKey, localName } from '../../src/shared/rules/localName'

interface Named extends Node<Named> {
  name: string
}

const place: Place<Named> = {
  entries: async () => new Map(),
  join,
  info: async () => ({ size: 0, modifiedAt: 0 }),
  name: (node) => localName(node.name, 'mac'),
  key: localKey,
  refused: (name) => ({ name })
}

const many = (count: number, name: (n: number) => string): Named[] => Array.from({ length: count }, (_, n) => ({ name: name(n), kind: 'file', size: 0, modifiedAt: 0, children: [] }))

async function timed(nodes: Named[]): Promise<{ names: string[]; took: number; stopped: number }> {
  const delay = monitorEventLoopDelay({ resolution: 10 })
  delay.enable()
  await new Promise((resolve) => setTimeout(resolve, 30))
  const from = performance.now()
  const { planned } = await planNames('/into', nodes, place)
  const took = performance.now() - from
  await new Promise((resolve) => setTimeout(resolve, 30))
  delay.disable()
  return { names: planned.map((node) => node.name), took, stopped: delay.max / 1e6 }
}

const cases: [string, (n: number) => string][] = [
  // 못 쓰는 글자를 바꾸면 모두 같은 이름이 된다
  ['같은 이름이 되는 것', () => 'a:b.txt'],
  ['대소문자만 다른 것', (n) => [...'abcdefghijklmnop'].map((letter, bit) => (n & (1 << bit) ? letter.toUpperCase() : letter)).join('')],
  ['1,000글자 이름', (n) => `${'x'.repeat(994)}${String(n).padStart(6, '0')}`],
  ['1,000글자 한글 이름과 확장자', (n) => `${'가'.repeat(990)}${String(n).padStart(6, '0')}.txt`]
]

for (const [label, name] of cases) {
  test(`${label} 5만 개: 빨리 끝나고 그동안 main이 오래 멈추지 않는다`, async () => {
    const { names, took, stopped } = await timed(many(50_000, name))
    assert.equal(new Set(names.map(localKey)).size, 50_000)
    assert.ok(names.every((out) => Buffer.byteLength(out) <= 255))
    assert.ok(took < 1000, `${Math.round(took)}ms`)
    assert.ok(stopped < 200, `${Math.round(stopped)}ms 멈춤`)
  })
}

test('번호는 이미 있는 것을 건너뛰고, 적어 둔 다음 번호는 늘 빈 것이다', () => {
  const taken = new Set(['a.txt', 'a (2).txt'])
  const seen = new Map<string, number>()
  const out = [1, 2, 3].map(() => {
    const name = freeLocalName('a.txt', taken, false, localKey, seen)
    taken.add(localKey(name))
    return name
  })
  assert.deepEqual(out, ['a (1).txt', 'a (3).txt', 'a (4).txt'])
})
