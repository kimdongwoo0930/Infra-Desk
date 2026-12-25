// 지문, known_hosts, 판정. 네트워크 없이 ssh-keygen과 같은지 본다
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { algorithmsFor, describeHostKey, keyNameOfLabel } from '../../../src/main/ssh/trust/hostKey'
import { judge, type Evidence } from '../../../src/main/ssh/trust/judge'
import { knownHostName, parseKnownLine, readKnownHosts, type KnownEntry } from '../../../src/main/ssh/trust/knownHosts'
import { makeHome, makeKey } from '../../helpers/ssh-practice'
import { live } from '../../helpers/net'
import { tempDir } from '../../helpers/temp'

const KEYS = {
  'ED25519': makeKey('ed25519'),
  'RSA 2048': makeKey('rsa', 2048),
  'RSA 3072': makeKey('rsa', 3072),
  'RSA 4096': makeKey('rsa', 4096),
  'ECDSA P-256': makeKey('ecdsa', 256),
  'ECDSA P-384': makeKey('ecdsa', 384),
  'ECDSA P-521': makeKey('ecdsa', 521)
}
const mine = KEYS['ED25519']
const another = makeKey('ed25519')
const rsa = KEYS['RSA 2048']

test('지문과 종류가 ssh-keygen -lf와 같다', () => {
  for (const [type, key] of Object.entries(KEYS)) {
    const found = describeHostKey(key.blob)
    assert.equal(found?.fingerprint, key.fingerprint, type)
    assert.equal(found?.type, type)
    assert.equal(keyNameOfLabel(type), found?.name)
  }
})

test('깨졌거나 모르는 키는 설명하지 않는다', () => {
  const str = (text: string): Buffer => Buffer.concat([Buffer.from([0, 0, 0, text.length]), Buffer.from(text)])
  for (const blob of [
    Buffer.alloc(0),
    Buffer.from('garbage'),
    mine.blob.subarray(0, 20),
    rsa.blob.subarray(0, rsa.blob.length - 1),
    str('ssh-ed25519'),
    Buffer.concat([str('ssh-dss'), str('p'), str('q')]),
    Buffer.concat([str('ssh-rsa'), str('e'), str('\0')]),
    Buffer.concat([str('sk-ssh-ed25519'), str('k')])
  ]) assert.equal(describeHostKey(blob), undefined)
})

test('1024비트보다 작은 RSA 키는 받지 않는다', () => {
  const str = (data: Buffer | string): Buffer => {
    const body = Buffer.from(data)
    const length = Buffer.alloc(4)
    length.writeUInt32BE(body.length)
    return Buffer.concat([length, body])
  }
  // 맨 앞 비트가 켜진 modulus에는 부호 자리 0바이트가 붙는다
  const rsaBlob = (bits: number): Buffer => {
    const modulus = Buffer.alloc(Math.ceil(bits / 8), 0xff)
    modulus[0] = 0xff >> (modulus.length * 8 - bits)
    return Buffer.concat([str('ssh-rsa'), str(Buffer.from([1, 0, 1])), str(Buffer.concat([Buffer.alloc(1), modulus]))])
  }
  for (const bits of [512, 768, 1023]) assert.equal(describeHostKey(rsaBlob(bits)), undefined, String(bits))
  for (const bits of [1024, 1025]) assert.equal(describeHostKey(rsaBlob(bits))?.type, `RSA ${bits}`)
})

test('SHA-1 방식(ssh-rsa, ssh-dss)은 달라고 하지 않고, 아는 종류를 앞에 둔다', () => {
  for (const known of [[], ['ssh-rsa'], ['ssh-dss'], ['ecdsa-sha2-nistp384']]) {
    const list: string[] = algorithmsFor(known)
    assert.ok(!list.includes('ssh-rsa') && !list.includes('ssh-dss'))
    assert.equal(list.length, 6)
    assert.equal(new Set(list).size, 6)
  }
  assert.deepEqual(algorithmsFor(['ssh-rsa']).slice(0, 2), ['rsa-sha2-512', 'rsa-sha2-256'])
  assert.equal(algorithmsFor(['ecdsa-sha2-nistp384'])[0], 'ecdsa-sha2-nistp384')
  assert.equal(algorithmsFor([])[0], 'ssh-ed25519')
})

const KNOWN = [
  `# 주석 ${mine.line}`,
  '',
  `plain ${mine.line}`,
  `one,two,10.0.0.5 ${mine.line} 설명`,
  `[port]:2222 ${mine.line}`,
  `*.example.test ${mine.line}`,
  `web? ${mine.line}`,
  `*.lab,!bad.lab ${mine.line}`,
  `!only.no ${mine.line}`,
  `@revoked gone ${mine.line}`,
  `@cert-authority ca ${mine.line}`,
  `@unknown-marker odd ${mine.line}`,
  'broken',
  'broken ssh-ed25519',
  'broken ssh-ed25519 !!!!',
  `broken ssh-rsa ${mine.line.split(' ')[1]}`,
  `[*.wild]:22?? ${mine.line}`,
  `::1 ${mine.line}`,
  `[fe80::2]:2200 ${mine.line}`,
  `\ttabbed\t${mine.line.replace(' ', '\t')}`,
  `multi ${rsa.line}`,
  `multi ${another.line}`,
  `MiXed.Case ${mine.line}`
].join('\r\n')

const QUERIES: [string, number][] = [
  ['plain', 22], ['plain', 2222], ['one', 22], ['two', 22], ['10.0.0.5', 22], ['10.0.0.50', 22],
  ['port', 2222], ['port', 22], ['port', 2223], ['a.example.test', 22], ['example.test', 22], ['web1', 22], ['web', 22], ['web12', 22],
  ['good.lab', 22], ['bad.lab', 22], ['only.no', 22], ['gone', 22], ['ca', 22], ['odd', 22],
  ['a.wild', 2200], ['a.wild', 22], ['::1', 22], ['fe80::2', 2200], ['tabbed', 22], ['multi', 22], ['mixed.case', 22], ['nobody', 22]
]

/** ssh-keygen -F가 고른 줄 번호. 인증 기관의 줄은 우리는 쓰지 않는다 */
function keygenLines(file: string, name: string): number[] {
  const { stdout } = spawnSync('ssh-keygen', ['-F', name, '-f', file], { encoding: 'utf8' })
  return [...stdout.matchAll(/found: line (\d+)( CA)?/g)].filter((m) => !m[2]).map((m) => Number(m[1]))
}

test('known_hosts에서 고르는 줄이 ssh-keygen -F와 같다 (평문과 해시)', async () => {
  const plainFile = join(tempDir(), 'known_hosts')
  writeFileSync(plainFile, KNOWN)
  // ssh-keygen -H는 무늬가 없는 이름만 해시한다
  const hashedFile = join(tempDir(), 'known_hosts')
  writeFileSync(hashedFile, [`plain ${mine.line}`, `one,two ${mine.line}`, `[port]:2222 ${mine.line}`, `::1 ${mine.line}`, `@revoked gone ${mine.line}`].join('\n') + '\n')
  execFileSync('ssh-keygen', ['-H', '-f', hashedFile], { stdio: 'ignore' })
  let total = 0
  for (const file of [plainFile, hashedFile]) {
    for (const [host, port] of QUERIES) {
      const ours = (await readKnownHosts(file, host, port, live())).map((e) => e.line)
      assert.deepEqual(ours, keygenLines(file, knownHostName(host, port)), `${file === plainFile ? '평문' : '해시'} ${host}:${port}`)
      total += ours.length
    }
  }
  assert.equal(total, 22)
  // 키가 깨진 줄은 쓰지 않는다. ssh-keygen -F는 이름만 보고 고르지만 ssh도 접속 때는 건너뛴다
  assert.deepEqual(await readKnownHosts(plainFile, 'broken', 22, live()), [])
})

test('적은 주소는 소문자와 괄호를 뗀 모양으로 찾고, 취소한 키는 포트 없는 줄로도 막는다', () => {
  assert.equal(knownHostName('[::1]', 22), '::1')
  assert.equal(knownHostName('Host.Example', 2222), '[host.example]:2222')
  assert.ok(parseKnownLine(`host.example ${mine.line}`, 1, 'HOST.example', 22))
  assert.equal(parseKnownLine(`h ${mine.line}`, 1, 'h', 2222), undefined)
  assert.equal(parseKnownLine(`@revoked h ${mine.line}`, 1, 'h', 2222)?.revoked, true)
})

test('파일이 없거나 못 읽으면 빈 목록, 큰 파일도 읽고, 취소하면 던진다', async () => {
  const home = makeHome(`${'filler '.concat(mine.line, '\n').repeat(100_000)}target ${mine.line}`)
  const file = join(home, '.ssh', 'known_hosts')
  assert.deepEqual((await readKnownHosts(file, 'target', 22, live())).map((e) => e.line), [100_001])
  assert.deepEqual(await readKnownHosts(join(home, 'none'), 'target', 22, live()), [])
  // 파일이 아닌 것
  assert.deepEqual(await readKnownHosts(home, 'target', 22, live()), [])
  if (process.platform !== 'win32') {
    const pipe = join(home, 'pipe')
    execFileSync('mkfifo', [pipe])
    assert.deepEqual(await readKnownHosts(pipe, 'target', 22, live()), [])
    chmodSync(file, 0)
    assert.deepEqual(await readKnownHosts(file, 'target', 22, live()), [])
    chmodSync(file, 0o600)
  }
  await assert.rejects(readKnownHosts(file, 'target', 22, AbortSignal.abort()))
})

test('판정표: 신뢰한 지문(앱) → known_hosts → 묻기', () => {
  const key = describeHostKey(mine.blob)!
  const entry = (k: { blob: Buffer }, revoked = false): KnownEntry => ({ line: 1, revoked, name: describeHostKey(k.blob)!.name, blob: k.blob })
  const stored = (k: { blob: Buffer }) => ({ type: describeHostKey(k.blob)!.type, fingerprint: describeHostKey(k.blob)!.fingerprint, trustedAt: 1 })
  const same = entry(mine)
  const differs = entry(another)
  const otherType = entry(rsa)
  const revoked = entry(mine, true)
  const dss: KnownEntry = { line: 1, revoked: false, name: 'ssh-dss', blob: Buffer.from('dss') }
  const seen = stored(mine)
  const cases: [string, Evidence, string][] = [
    ['아무것도 없음', { known: [] }, 'ask'],
    ['앱과 같음', { trusted: stored(mine), known: [] }, 'pass app'],
    ['앱과 같으면 known_hosts의 다른 키는 보지 않음', { trusted: stored(mine), known: [differs] }, 'pass app'],
    ['앱과 같아도 취소된 키는 막음', { trusted: stored(mine), known: [revoked] }, 'block revoked'],
    ['앱과 같고 다른 키의 취소', { trusted: stored(mine), known: [entry(another, true)] }, 'pass app'],
    ['앱과 다름', { trusted: stored(another), known: [] }, 'block changed-app'],
    ['앱과 다르면 known_hosts에 같아도 막음', { trusted: stored(another), known: [same] }, 'block changed-app'],
    ['앱과 종류만 다름', { trusted: stored(rsa), known: [same] }, 'block changed-app'],
    ['known_hosts 같음', { known: [same] }, 'pass known_hosts'],
    ['여러 줄 중 하나가 같음', { known: [differs, same] }, 'pass known_hosts'],
    ['known_hosts 다름', { known: [differs] }, 'block changed-known'],
    ['다른 종류와 같은 종류의 다른 키', { known: [otherType, differs] }, 'block changed-known'],
    ['취소됨', { known: [revoked] }, 'block revoked'],
    ['같은 줄이 있어도 취소가 먼저', { known: [same, revoked] }, 'block revoked'],
    ['다른 키의 취소는 상관없음', { known: [entry(another, true)] }, 'ask'],
    ['우리가 달라는 다른 종류만', { known: [otherType] }, 'block changed-known'],
    ['요청하지 않는 종류만', { known: [dss] }, 'ask other'],
    ['요청하지 않는 종류와 다른 종류', { known: [dss, otherType] }, 'block changed-known'],
    ['방금 신뢰', { known: [], confirmed: seen }, 'pass user'],
    ['방금 신뢰, 요청하지 않는 종류만', { known: [dss], confirmed: seen }, 'pass user'],
    ['방금 신뢰해도 다른 종류', { known: [otherType], confirmed: seen }, 'block changed-known'],
    ['그 사이 known_hosts에 생김', { known: [same], confirmed: seen }, 'pass known_hosts'],
    ['신뢰하는 사이에 달라짐', { known: [], confirmed: stored(another) }, 'block changed-while-trusting'],
    ['달라졌으면 known_hosts에 있어도 막음', { known: [same], confirmed: stored(another) }, 'block changed-while-trusting'],
    ['달라졌으면 앱과 같아도 막음', { known: [], trusted: stored(mine), confirmed: stored(another) }, 'block changed-while-trusting'],
    ['신뢰했어도 취소된 키', { known: [revoked], confirmed: seen }, 'block revoked'],
    ['신뢰했어도 known_hosts와 다름', { known: [differs], confirmed: seen }, 'block changed-known'],
    ['신뢰했어도 앱과 다름', { known: [], trusted: stored(another), confirmed: seen }, 'block changed-app']
  ]
  for (const [name, evidence, expected] of cases) {
    const result = judge(key, evidence)
    const got =
      result.action === 'pass' ? `pass ${result.source}` : result.action === 'block' ? `block ${result.reason}` : result.otherTypeKnown ? 'ask other' : 'ask'
    assert.equal(got, expected, name)
  }
})

test('끝 한 바이트만 다른 키는 다른 키다', () => {
  const key = describeHostKey(mine.blob)!
  const near = Buffer.from(mine.blob)
  near[near.length - 1]! ^= 1
  const entry = (revoked: boolean): KnownEntry => ({ line: 1, revoked, name: key.name, blob: near })
  assert.equal(judge(key, { known: [entry(false)] }).action, 'block')
  assert.equal(judge(key, { known: [entry(true)] }).action, 'ask')
})

test('저장된 지문의 형식이 틀리면 믿지도 통과시키지도 않는다', () => {
  const key = describeHostKey(mine.blob)!
  const good = key.fingerprint
  for (const fingerprint of ['', good.slice(0, -1), `${good}A`, `${good}=`, good.replace('SHA256:', 'sha256:'), good.slice(7), ` ${good}`, `${good.slice(0, 30)}…`]) {
    for (const extra of [{}, { confirmed: key }, { known: [{ line: 1, revoked: false, name: key.name, blob: key.blob }] }]) {
      const result = judge(key, { known: [], ...extra, trusted: { type: 'ED25519', fingerprint } })
      assert.deepEqual([result.action, 'reason' in result && result.reason], ['block', 'stored-broken'], fingerprint)
    }
  }
  // 앞부분이 같아도 끝 글자가 다르면 다른 지문
  const near = good.slice(0, -1) + (good.endsWith('A') ? 'B' : 'A')
  assert.equal(judge(key, { known: [], trusted: { type: 'ED25519', fingerprint: near } }).action, 'block')
  assert.equal(judge(key, { known: [], confirmed: { type: 'ED25519', fingerprint: near } }).action, 'block')
})
