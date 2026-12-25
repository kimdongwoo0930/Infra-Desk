import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, createHmac, createCipheriv, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { link, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { before, test } from 'node:test'
import { ensureSshDir, moveFile, setMode, type MoveOps } from '../../src/main/keys/fixKey'
import { keyFileMaxBytes } from '../../src/main/config/keys'
import { inspectKey } from '../../src/main/keys/inspectKey'
import { usePlatform } from '../../src/main/system/platform'
import { tempDir, unixModes } from '../helpers/temp'

// 연습용 키는 임시 폴더에 ssh-keygen으로 만든다
const home = tempDir()
const PASS = 'test pass 암호'

const make = (name: string, args: string[], pass = ''): void => {
  execFileSync('ssh-keygen', ['-q', '-f', join(home, name), '-N', pass, '-C', 'test', ...args])
}
/** ssh-keygen이 말하는 지문 */
const fingerprint = (name: string): string =>
  execFileSync('ssh-keygen', ['-lf', join(home, `${name}.pub`)]).toString().split(' ')[1]!

const KINDS: [string, string[], string, 'openssh' | 'pem'][] = [
  ['ed', ['-t', 'ed25519'], 'ED25519', 'openssh'],
  ['rsa', ['-t', 'rsa', '-b', '2048'], 'RSA 2048', 'openssh'],
  ['ec', ['-t', 'ecdsa', '-b', '384'], 'ECDSA 384', 'openssh'],
  ['rsapem', ['-t', 'rsa', '-b', '2048', '-m', 'PEM'], 'RSA 2048', 'pem'],
  ['ecpem', [], 'ECDSA 256', 'pem']
]

/**
 * macOS ssh-keygen의 PEM ECDSA는 ssh2가 못 읽는 모양이라, 곡선 이름을 적는 옛 PEM으로 Node가 만든다.
 * 한글 암호를 명령 인자로 넘기지 않아 OS마다 같다
 */
function makeEcPem(name: string, pass: string): void {
  const path = join(home, name)
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'sec1', format: 'pem', ...(pass && { cipher: 'aes-128-cbc', passphrase: pass }) }
  })
  writeFileSync(path, privateKey, { mode: 0o600 })
  chmodSync(path, 0o600)
  const jwk = createPublicKey(publicKey).export({ format: 'jwk' })
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')])
  const blob = Buffer.concat(['ecdsa-sha2-nistp256', 'nistp256', point].flatMap((part) => {
    const body = Buffer.from(part)
    return [Buffer.from([0, 0, 0, body.length]), body]
  }))
  writeFileSync(`${path}.pub`, `ecdsa-sha2-nistp256 ${blob.toString('base64')} test\n`)
}

before(() => {
  for (const [name, args] of KINDS) {
    if (name === 'ecpem') {
      makeEcPem(name, '')
      makeEcPem(`${name}-enc`, PASS)
      continue
    }
    make(name, args)
    make(`${name}-enc`, args, PASS)
  }
})

const get = async (name: string, pass?: string) => {
  const result = await inspectKey(`~/${name}`, home, pass)
  assert.ok(result.ok, `${name}: ${!result.ok && result.message}`)
  return result.value
}

const code = async (path: string, pass?: string) => {
  const result = await inspectKey(path, home, pass)
  return result.ok ? 'ok' : result.code
}

for (const [name, , type, format] of KINDS) {
  test(`${type} (${format}), 암호 없음`, async () => {
    const key = await get(name)
    assert.deepEqual(
      [key.type, key.format, key.encrypted, key.fingerprint, key.path, key.mode, key.tooOpen],
      [type, format, false, fingerprint(name), `~/${name}`, unixModes ? '600' : null, false]
    )
  })

  test(`${type} (${format}), 암호 있음`, async () => {
    const locked = await get(`${name}-enc`)
    assert.equal(locked.encrypted, true)
    // 옛 PEM은 풀기 전에는 지문을 알 수 없다
    assert.equal(locked.fingerprint, format === 'pem' ? '' : fingerprint(`${name}-enc`))
    const open = await get(`${name}-enc`, PASS)
    assert.deepEqual([open.type, open.fingerprint], [type, fingerprint(`${name}-enc`)])
    assert.equal(await code(`~/${name}-enc`, 'wrong'), 'wrong-passphrase')
  })
}

test('ssh2가 못 읽는 PEM은 지원하지 않는다고 알린다', async () => {
  make('explicit', ['-t', 'ecdsa', '-m', 'PEM'])
  make('explicit-enc', ['-t', 'ecdsa', '-m', 'PEM'], PASS)
  const result = await inspectKey('~/explicit', home)
  // ssh-keygen이 곡선 이름을 적는 환경이면 읽힌다
  if (!result.ok) {
    assert.equal(result.code, 'unsupported')
    assert.equal(await code('~/explicit-enc', PASS), 'unsupported')
    assert.equal(await code('~/explicit-enc', 'wrong'), 'wrong-passphrase')
  }
})

test('공개 키, 엉뚱한 파일, 깨진 키, 큰 파일, 폴더, 파이프, 없는 파일', async () => {
  writeFileSync(join(home, 'note.txt'), 'hello')
  writeFileSync(join(home, 'broken'), '-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----\n')
  writeFileSync(join(home, 'broken-pem'), '-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----\n')
  writeFileSync(join(home, 'pkcs8'), '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n')
  writeFileSync(join(home, 'big'), Buffer.alloc(keyFileMaxBytes + 1, 'a'))
  mkdirSync(join(home, 'folder'))
  // Windows에는 mkfifo가 없음
  if (unixModes) execFileSync('mkfifo', [join(home, 'pipe')])
  assert.equal(await code('~/ed.pub'), 'public-key')
  assert.equal(await code('~/note.txt'), 'not-a-key')
  assert.equal(await code('~/broken'), 'not-a-key')
  assert.equal(await code('~/broken-pem'), 'not-a-key')
  assert.equal(await code('~/pkcs8'), 'unsupported')
  assert.equal(await code('~/big'), 'too-big')
  assert.equal(await code('~/folder'), 'not-a-file')
  if (unixModes) assert.equal(await code('~/pipe'), 'not-a-file')
  assert.equal(await code('~/nothing'), 'not-found')
  assert.equal(await code('relative/path'), 'not-found')
  assert.equal(await code('~/a\0b'), 'not-found')
})

test('권한이 열려 있고 다운로드 폴더에 있는 것, 링크를 알아본다', async () => {
  mkdirSync(join(home, 'Downloads'))
  writeFileSync(join(home, 'Downloads/dl.key'), readFileSync(join(home, 'ed')))
  chmodSync(join(home, 'Downloads/dl.key'), 0o644)
  const risky = await get('Downloads/dl.key')
  assert.deepEqual([risky.mode, risky.tooOpen, risky.inDownloads, risky.link], [unixModes ? '644' : null, unixModes, true, false])
  symlinkSync(join(home, 'Downloads/dl.key'), join(home, 'link'))
  const linked = await get('link')
  assert.deepEqual([linked.link, linked.path], [true, '~/link'])
})

test('권한 고치기는 링크를 따라가지 않고, 옮기기는 덮어쓰지 않는다', async () => {
  const other = tempDir()
  writeFileSync(join(other, 'target'), 'x', { mode: 0o644 })
  symlinkSync(join(other, 'target'), join(other, 'link'))
  // Windows에는 권한과 O_NOFOLLOW가 없다. 그래서 앱도 거기서는 권한을 고치지 않는다
  const sameMode = (path: string, mode: number): void => {
    if (unixModes) assert.equal(statSync(path).mode & 0o777, mode, path)
  }
  if (unixModes) await assert.rejects(setMode(join(other, 'link'), 0o600, statSync(join(other, 'link'))))
  sameMode(join(other, 'target'), 0o644)

  await ensureSshDir(other)
  sameMode(join(other, '.ssh'), 0o700)
  writeFileSync(join(other, '.ssh/target'), 'already')
  const id = statSync(join(other, 'target'))
  await assert.rejects(moveFile(join(other, 'target'), join(other, '.ssh/target'), id), { code: 'EEXIST' })
  assert.equal(readFileSync(join(other, '.ssh/target'), 'utf8'), 'already')
  // 검사한 파일이 아니면 옮기지도 권한을 고치지도 않는다
  // NTFS의 파일 번호는 1을 더해도 같은 수일 만큼 클 수 있어 디스크 번호를 바꾼다
  const wrong = { dev: id.dev + 1, ino: id.ino }
  await assert.rejects(moveFile(join(other, 'target'), join(other, '.ssh/moved'), wrong), { code: 'ECHANGED' })
  await assert.rejects(setMode(join(other, 'target'), 0o600, wrong), { code: 'ECHANGED' })
  assert.equal(existsSync(join(other, '.ssh/moved')), false)
  sameMode(join(other, 'target'), 0o644)
  await moveFile(join(other, 'target'), join(other, '.ssh/moved'), id)
  assert.equal(existsSync(join(other, 'target')), false)
  assert.equal(readFileSync(join(other, '.ssh/moved'), 'utf8'), 'x')
})

test('옮기다 실패하면 원래 파일이 그대로일 때만 새 파일을 지운다. 키가 두 곳에서 다 없어지지 않는다', async () => {
  const boom = () => Object.assign(new Error('x'), { code: 'EIO' })
  // [이름, 거는 방법(link)과 복사, 원래 파일에 일어난 일, 기대하는 오류]
  for (const linked of [true, false]) {
    for (const [name, happen, code] of [
      ['그대로', () => {}, 'EIO'],
      ['없어짐', (from: string) => rmSync(from), 'EKEPT'],
      ['다른 파일로 바뀜', (from: string) => (writeFileSync(`${from}.new`, 'other'), renameSync(`${from}.new`, from)), 'EKEPT']
    ] as const) {
      const dir = tempDir()
      const from = join(dir, 'key')
      const to = join(dir, 'moved')
      writeFileSync(from, 'secret key')
      const ops: MoveOps = {
        link: linked ? link : () => Promise.reject(Object.assign(new Error('x'), { code: 'EXDEV' })),
        // 원래 파일을 지우려는 순간에 일이 생기고 실패한다
        unlink: async (path) => {
          if (path !== from) return unlink(path)
          happen(from)
          throw boom()
        }
      }
      await assert.rejects(moveFile(from, to, statSync(from), ops), { code }, name)
      if (code === 'EKEPT') assert.equal(readFileSync(to, 'utf8'), 'secret key', name)
      else assert.deepEqual([readFileSync(from, 'utf8'), existsSync(to)], ['secret key', false], name)
    }
  }
})

/** PuTTY의 PPK(버전 2) 파일. puttygen이 없어서 형식대로 만든다 */
function makePpk(passphrase: string): { text: string; fingerprint: string } {
  const jwk = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' })
  const string = (data: Buffer | string): Buffer => {
    const body = Buffer.from(data)
    const length = Buffer.alloc(4)
    length.writeUInt32BE(body.length)
    return Buffer.concat([length, body])
  }
  const number = (value: string): Buffer => {
    const bytes = Buffer.from(value, 'base64url')
    return string(bytes[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes)
  }
  const pub = Buffer.concat([string('ssh-rsa'), number(jwk.e!), number(jwk.n!)])
  let priv = Buffer.concat([number(jwk.d!), number(jwk.p!), number(jwk.q!), number(jwk.qi!)])
  const encryption = passphrase ? 'aes256-cbc' : 'none'
  if (passphrase) priv = Buffer.concat([priv, Buffer.alloc((16 - (priv.length % 16)) % 16)])
  const mac = createHmac('sha1', createHash('sha1').update('putty-private-key-file-mac-key').update(passphrase).digest())
    .update(Buffer.concat([string('ssh-rsa'), string(encryption), string('test'), string(pub), string(priv)]))
    .digest('hex')
  if (passphrase) {
    const part = (n: number) => createHash('sha1').update(Buffer.from([0, 0, 0, n])).update(passphrase).digest()
    const cipher = createCipheriv('aes-256-cbc', Buffer.concat([part(0), part(1)]).subarray(0, 32), Buffer.alloc(16))
    cipher.setAutoPadding(false)
    priv = Buffer.concat([cipher.update(priv), cipher.final()])
  }
  const lines = (data: Buffer) => data.toString('base64').match(/.{1,64}/g)!
  const block = (name: string, data: Buffer) => [`${name}-Lines: ${lines(data).length}`, ...lines(data)]
  return {
    text: [
      'PuTTY-User-Key-File-2: ssh-rsa',
      `Encryption: ${encryption}`,
      'Comment: test',
      ...block('Public', pub),
      ...block('Private', priv),
      `Private-MAC: ${mac}`,
      ''
    ].join('\r\n'),
    fingerprint: `SHA256:${createHash('sha256').update(pub).digest('base64').replace(/=+$/, '')}`
  }
}

test('PuTTY의 .ppk(버전 2 RSA)를 읽는다', async () => {
  for (const pass of ['', PASS]) {
    const { text, fingerprint: expected } = makePpk(pass)
    writeFileSync(join(home, 'putty.ppk'), text)
    const locked = await get('putty.ppk')
    assert.deepEqual([locked.format, locked.type, locked.encrypted, locked.fingerprint], ['ppk', 'RSA 2048', Boolean(pass), expected])
    if (pass) {
      assert.equal((await get('putty.ppk', pass)).fingerprint, expected)
      assert.equal(await code('~/putty.ppk', 'wrong'), 'wrong-passphrase')
    }
  }
})

test('읽지 못하는 PuTTY 키는 무엇을 해야 하는지 알린다', async () => {
  for (const head of ['PuTTY-User-Key-File-3: ssh-rsa', 'PuTTY-User-Key-File-2: ssh-ed25519']) {
    writeFileSync(join(home, 'new.ppk'), `${head}\r\nEncryption: none\r\n`)
    const result = await inspectKey('~/new.ppk', home)
    assert.ok(!result.ok && result.code === 'unsupported' && /Export OpenSSH/.test(result.message))
  }
})

test('CRLF 줄바꿈과 BOM이 있는 키도 읽는다', async () => {
  for (const name of ['ed', 'ed-enc', 'rsapem', 'rsapem-enc']) {
    const text = readFileSync(join(home, name), 'utf8').replaceAll('\n', '\r\n')
    for (const [suffix, content] of [['crlf', text], ['bom', `\uFEFF${text}`]] as const) {
      writeFileSync(join(home, `${name}-${suffix}`), content)
      chmodSync(join(home, `${name}-${suffix}`), 0o600)
      const key = await get(`${name}-${suffix}`, name.endsWith('enc') ? PASS : undefined)
      assert.equal(key.fingerprint, fingerprint(name), `${name} ${suffix}`)
    }
  }
})

test('권한을 확인하지 않는 OS(Windows)에서는 "괜찮다"고도 "열려 있다"고도 하지 않는다', async () => {
  writeFileSync(join(home, 'open-key'), readFileSync(join(home, 'ed')))
  chmodSync(join(home, 'open-key'), 0o644)
  // 경로는 이 OS의 것을 두고 권한 규칙만 바꾼다
  const restore = usePlatform(process.platform, { hasFileModes: false })
  try {
    const key = await get('open-key')
    assert.deepEqual([key.mode, key.tooOpen], [null, false])
  } finally {
    restore()
  }
})
