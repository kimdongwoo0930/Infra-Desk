import type { InfraDeskApi } from '../../../shared/bridge/api'
import type { ImportAuth, ImportHost, SshConfigList, TailscaleImportDevice, TailscaleList } from '../../../shared/models'
import { channel, delay, fail, ok, state } from './store'
import { MISSING_KEY } from './rules'
import { DAY } from './timing'

const ONE_PASSWORD = '~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock'

function sshList(): SshConfigList {
  const key = (path: string): ImportAuth => ({ kind: 'key', path })
  const host = (alias: string, address: string, user: string, auth: ImportAuth, more: Partial<ImportHost> = {}): ImportHost => ({
    alias,
    host: address,
    port: 22,
    user,
    auth,
    keyMissing: false,
    ...more
  })
  const blocked = (reason: 'jump' | 'not-a-server' | 'invalid', message: string) => ({ blocked: { reason, message } })
  return {
    hosts: [
      host('oci-a1', '129.154.52.10', 'ubuntu', key('~/.ssh/oci_a1')),
      host('oci-a2', '129.154.60.211', 'ubuntu', key('~/.ssh/oci_a1'), { openKey: { command: "chmod 600 '/Users/me/.ssh/oci_a1'" } }),
      host('raspberrypi', '192.168.0.31', 'pi', { kind: 'agent', identityAgent: ONE_PASSWORD, publicKey: '~/.ssh/pi.pub' }),
      host('old-vps', '45.32.11.8', 'root', key(MISSING_KEY), { keyMissing: true, localUser: true }),
      host('mac-mini', '192.168.0.12', 'dongwoo', { kind: 'password' }),
      host('build-box', '192.168.0.44', 'ci', key('~/.ssh/locked_ed25519')),
      host('ts-box', '100.71.8.2', 'login', { kind: 'agent' }),
      host('inner-db', '10.0.0.5', 'ubuntu', key('~/.ssh/oci_a1'), blocked('jump', '다른 서버를 거쳐 접속하는 서버예요')),
      host('orb', 'orb', 'dongwoo', key('~/.orbstack/ssh/id_ed25519'), blocked('jump', '다른 프로그램을 거쳐 접속하는 서버예요')),
      host('typo', 'typo.example', 'me', { kind: 'agent' }, { port: NaN, ...blocked('invalid', '포트가 숫자가 아니에요. config의 Port 줄을 고쳐 주세요') }),
      host('github.com', 'github.com', 'git', key('~/.ssh/id_ed25519'), blocked('not-a-server', 'Git 전용'))
    ],
    skippedMatches: ['exec'],
    unread: [
      { path: '~/.ssh/conf.d/work', reason: 'unsafe', message: '다른 사용자가 고칠 수 있어서 읽지 않았어요' },
      { path: '~/.ssh/conf.d/old', reason: 'denied', message: '읽을 권한이 없어요' }
    ],
    unreadMore: 0,
    droppedLines: 1,
    truncated: false,
    timedOut: false
  }
}

function readTailscale(): TailscaleList {
  if (!state.tailscaleRunning) return { state: 'off' }
  const tailnet = 'tail3f2a.ts.net'
  const device = (name: string, ip: string, os: string, online: boolean, ssh: boolean, reason?: 'this-device' | 'mobile' | 'windows'): TailscaleImportDevice => {
    const full = name.includes('.') ? name : `${name}.${tailnet}`
    return {
      name,
      ip,
      addresses: [ip, full, name],
      id: `mock-${ip}`,
      dns: full,
      owner: name.endsWith('.ts.net') ? 'shared' : 'mine',
      os,
      online,
      ssh,
      mobile: reason === 'mobile',
      ...(reason && { blocked: { reason, message: { 'this-device': '이 기기', mobile: '휴대폰과 태블릿은 추가할 수 없어요', windows: 'Windows는 아직 추가할 수 없어요' }[reason] } })
    }
  }
  return {
    state: 'on',
    tailnet,
    suggestedUser: 'dongwoo',
    devices: [
      device('dongwoo-mbp', '100.64.0.2', 'macOS', true, false, 'this-device'),
      device('discord-bot', '100.101.12.4', 'Linux', true, false),
      device('gaming-pc', '100.77.4.20', 'Windows', true, false, 'windows'),
      device('home-nas', '100.74.20.6', 'Linux', true, false),
      device('nas.friend-tail.ts.net', '100.93.5.2', 'Linux', true, false),
      device('oci-a1', '100.88.3.17', 'Linux', true, true),
      { ...device('raspberrypi', '100.70.5.9', 'Linux', false, true), lastSeenAt: Date.now() - 3 * DAY },
      device('iphone', '100.90.1.11', 'iOS', true, false, 'mobile'),
      device('galaxy-tab', '100.90.1.12', 'Android', false, false, 'mobile')
    ]
  }
}

const TAILSCALE_NAMES = ['oci-a1', 'home-nas', 'raspberrypi', 'discord-bot', 'dongwoo-mbp']

/** Tailscale 주소(100.x)나 Tailscale 이름인지 */
export const isTailscaleHost = (host: string): boolean =>
  host.startsWith('100.') || host.endsWith('.ts.net') || TAILSCALE_NAMES.includes(host.toLowerCase())

/** 꺼진 Tailscale 기기의 주소인지 */
export const isOfflineDevice = (ip: string): boolean => {
  const list = readTailscale()
  return list.state === 'on' && list.devices.some((d) => d.ip === ip && !d.online)
}

export const tailscaleChannel = channel(readTailscale)

export const importFrom: InfraDeskApi['importFrom'] = {
  async sshConfig() {
    await delay()
    if (state.sshConfigMissing) return fail('not-found', '~/.ssh/config 파일이 없어요')
    return ok(sshList())
  },
  async tailscale() {
    await delay()
    return readTailscale()
  },
  tailscaleChanged: (cb) => tailscaleChannel.subscribe(() => cb()),
  tailscaleOpener: async () => ({ kind: 'app' }),
  openTailscale: async () => ok(undefined)
}
