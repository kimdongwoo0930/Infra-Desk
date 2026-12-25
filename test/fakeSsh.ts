// 키 교환까지 직접 하는 가짜 SSH 서버. ssh2와 따로 만들어서
// "공개 키는 진짜인데 서명이 틀린 서버"를 흉내 내고, 클라이언트가 보낸 메시지를 모두 센다
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject
} from 'node:crypto'
import { createServer, type AddressInfo, type Socket } from 'node:net'
import type { TestContext } from 'node:test'

export const MSG = { DISCONNECT: 1, SERVICE_REQUEST: 5, SERVICE_ACCEPT: 6, KEXINIT: 20, NEWKEYS: 21, KEXDH_INIT: 30, KEXDH_REPLY: 31, USERAUTH_REQUEST: 50 }

const u32 = (n: number): Buffer => {
  const out = Buffer.alloc(4)
  out.writeUInt32BE(n)
  return out
}
const str = (data: Buffer | string): Buffer => {
  const body = Buffer.from(data)
  return Buffer.concat([u32(body.length), body])
}
const mpint = (data: Buffer): Buffer => {
  let at = 0
  while (at < data.length && data[at] === 0) at++
  const body = data.subarray(at)
  return str(body.length > 0 && body[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), body]) : body)
}
const sha256 = (...parts: (Buffer | string)[]): Buffer => {
  const hash = createHash('sha256')
  for (const part of parts) hash.update(part)
  return hash.digest()
}

/** 평문(block 8) 또는 aes-gcm(block 16, 길이는 빼고 맞춤)의 패킷 몸통 */
function frame(payload: Buffer, block: number, lengthCounts: boolean): Buffer {
  const fixed = (lengthCounts ? 4 : 0) + 1 + payload.length
  let pad = block - (fixed % block)
  if (pad < 4) pad += block
  return Buffer.concat([Buffer.from([pad]), payload, randomBytes(pad)])
}
const plain = (payload: Buffer): Buffer => {
  const body = frame(payload, 8, true)
  return Buffer.concat([u32(body.length), body])
}

function gcm(key: Buffer, iv: Buffer) {
  const nonce = Buffer.from(iv)
  const step = (): void => void nonce.writeBigUInt64BE(nonce.readBigUInt64BE(4) + 1n, 4)
  return {
    seal(payload: Buffer): Buffer {
      const body = frame(payload, 16, false)
      const cipher = createCipheriv('aes-128-gcm', key, nonce).setAAD(u32(body.length))
      const out = Buffer.concat([u32(body.length), cipher.update(body), cipher.final(), cipher.getAuthTag()])
      step()
      return out
    },
    open(length: Buffer, sealed: Buffer, tag: Buffer): Buffer {
      const decipher = createDecipheriv('aes-128-gcm', key, nonce).setAAD(length).setAuthTag(tag)
      const body = Buffer.concat([decipher.update(sealed), decipher.final()])
      step()
      return body.subarray(1, body.length - body[0]!)
    }
  }
}

export interface FakeOptions {
  /** 서버가 내미는 ed25519 공개 키. 진짜 서버의 것을 베낄 수 있다 */
  hostKey?: KeyObject
  /** 서명에 쓰는 개인 키. 없으면 엉터리 서명 */
  signer?: KeyObject
  /** 답을 NEWKEYS, SERVICE_ACCEPT까지 한 덩어리로 보낸다 */
  burst?: boolean
}

/** ed25519 공개 키의 SSH 형식 */
export const sshBlob = (key: KeyObject): Buffer =>
  Buffer.concat([str('ssh-ed25519'), str(key.export({ type: 'spki', format: 'der' }).subarray(-32))])

export async function fakeSsh(t: TestContext, { hostKey, signer, burst }: FakeOptions = {}) {
  const pair = generateKeyPairSync('ed25519')
  const blob = sshBlob(hostKey ?? pair.publicKey)
  /** 클라이언트가 보낸 메시지 번호 */
  const received: number[] = []
  const sockets = new Set<Socket>()
  /** 클라이언트가 보낸 바이트 (복호화한 것 포함) */
  const sent: Buffer[] = []
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.on('error', () => {}).on('close', () => sockets.delete(socket))
    const serverIdent = 'SSH-2.0-fake'
    const lists = ['curve25519-sha256', 'ssh-ed25519', 'aes128-gcm@openssh.com', 'aes128-gcm@openssh.com', 'hmac-sha2-256', 'hmac-sha2-256', 'none', 'none', '', '']
    const myInit = Buffer.concat([Buffer.from([MSG.KEXINIT]), randomBytes(16), ...lists.map((l) => str(l)), Buffer.alloc(5)])
    socket.write(`${serverIdent}\r\n`)
    socket.write(plain(myInit))

    let buffer = Buffer.alloc(0)
    let clientIdent: string | undefined
    let clientInit = Buffer.alloc(0)
    let inbound: ReturnType<typeof gcm> | undefined
    let outbound: ReturnType<typeof gcm> | undefined
    let encrypted = false
    const accept = Buffer.concat([Buffer.from([MSG.SERVICE_ACCEPT]), str('ssh-userauth')])

    const handle = (payload: Buffer): void => {
      sent.push(Buffer.from(payload))
      const type = payload[0]!
      received.push(type)
      if (type === MSG.KEXINIT) clientInit = Buffer.from(payload)
      if (type === MSG.NEWKEYS) encrypted = true
      if (type === MSG.SERVICE_REQUEST && !burst) socket.write(outbound!.seal(accept))
      if (type !== MSG.KEXDH_INIT) return
      const theirs = payload.subarray(5)
      const mine = generateKeyPairSync('x25519')
      const myPublic = mine.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)
      const prefix = Buffer.from('302a300506032b656e032100', 'hex')
      const publicKey = createPublicKey({ key: Buffer.concat([prefix, theirs]), format: 'der', type: 'spki' })
      const secret = mpint(diffieHellman({ privateKey: mine.privateKey, publicKey }))
      const hash = sha256(str(clientIdent!), str(serverIdent), str(clientInit), str(myInit), str(blob), str(theirs), str(myPublic), secret)
      const signature = signer ?? (hostKey ? undefined : pair.privateKey)
      const signed = signature ? sign(null, hash, signature) : randomBytes(64)
      const derive = (letter: string, length: number): Buffer => sha256(secret, hash, letter, hash).subarray(0, length)
      inbound = gcm(derive('C', 16), derive('A', 12))
      outbound = gcm(derive('D', 16), derive('B', 12))
      const reply = Buffer.concat([
        Buffer.from([MSG.KEXDH_REPLY]),
        str(blob),
        str(myPublic),
        str(Buffer.concat([str('ssh-ed25519'), str(signed)]))
      ])
      const out = [plain(reply), plain(Buffer.from([MSG.NEWKEYS]))]
      if (burst) out.push(outbound.seal(accept))
      socket.write(Buffer.concat(out))
    }

    socket.on('data', (data) => {
      sent.push(data)
      buffer = Buffer.concat([buffer, data])
      if (clientIdent === undefined) {
        const end = buffer.indexOf('\r\n')
        if (end < 0) return
        clientIdent = buffer.subarray(0, end).toString('latin1')
        buffer = buffer.subarray(end + 2)
      }
      while (buffer.length >= 4) {
        const length = buffer.readUInt32BE(0)
        const total = 4 + length + (encrypted ? 16 : 0)
        if (buffer.length < total) return
        const packet = buffer.subarray(0, total)
        buffer = buffer.subarray(total)
        handle(
          encrypted
            ? inbound!.open(packet.subarray(0, 4), packet.subarray(4, 4 + length), packet.subarray(4 + length))
            : packet.subarray(5, total - packet[4]!)
        )
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  return { port: (server.address() as AddressInfo).port, received, sent, sockets, blob, publicKey: hostKey ?? pair.publicKey }
}
