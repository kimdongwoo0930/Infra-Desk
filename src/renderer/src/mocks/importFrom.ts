import type { InfraDeskApi } from '../../../shared/bridge/api'
import type { SshConfigHost, TailscaleDevice, TailscaleState } from '../../../shared/models'
import { sameName } from '../../../shared/rules/serverRules'
import { channel, delay, fail, ok, state } from './store'
import { MISSING_KEY } from './rules'
import { DAY } from './timing'

const added = (name: string): boolean => state.servers.some((s) => sameName(s.name, name))

function sshHosts(): SshConfigHost[] {
  const key = (path: string): SshConfigHost['auth'] => ({ kind: 'key', path })
  const host = (alias: string, address: string, user: string, auth: SshConfigHost['auth'], keyMissing = false): SshConfigHost => ({
    alias,
    host: address,
    port: 22,
    user,
    auth,
    keyMissing,
    selectable: alias === 'github.com' ? 'not-a-server' : added(alias) ? 'already-added' : 'yes'
  })
  return [
    host('oci-a1', '129.154.52.10', 'ubuntu', key('~/.ssh/oci_a1')),
    host('oci-a2', '129.154.60.211', 'ubuntu', key('~/.ssh/oci_a1')),
    host('raspberrypi', '192.168.0.31', 'pi', { kind: 'agent', identityAgent: '1Password' }),
    host('old-vps', '45.32.11.8', 'root', key(MISSING_KEY), true),
    host('mac-mini', '192.168.0.10', 'dongwoo', key('~/.ssh/id_ed25519')),
    host('github.com', 'github.com', 'git', key('~/.ssh/id_ed25519'))
  ]
}

function readTailscale(): TailscaleState {
  const tailnet = 'tail3f2a.ts.net'
  if (!state.tailscaleRunning) return { running: false, tailnet, devices: [] }
  const device = (name: string, ip: string, os: string, online: boolean, ssh: boolean, suggestedUser: string): TailscaleDevice => {
    const mobile = os === 'iOS' || os === 'Android'
    return {
      name,
      ip,
      os,
      online,
      ssh,
      suggestedUser,
      mobile,
      selectable: name === 'dongwoo-mbp' ? 'this-device' : added(name) ? 'already-added' : 'yes'
    }
  }
  return {
    running: true,
    tailnet,
    devices: [
      device('oci-a1', '100.88.3.17', 'Linux', true, true, 'ubuntu'),
      device('home-nas', '100.74.20.6', 'Linux', true, false, 'dongwoo'),
      { ...device('raspberrypi', '100.70.5.9', 'Linux', false, true, 'pi'), lastSeenAt: Date.now() - 3 * DAY },
      device('discord-bot', '100.101.12.4', 'Linux', true, false, 'ubuntu'),
      device('dongwoo-mbp', '100.64.0.2', 'macOS', true, false, 'dongwoo'),
      device('iphone', '100.90.1.11', 'iOS', true, false, ''),
      device('galaxy-tab', '100.90.1.12', 'Android', false, false, '')
    ]
  }
}

const TAILSCALE_NAMES = ['oci-a1', 'home-nas', 'raspberrypi', 'discord-bot', 'dongwoo-mbp']

/** Tailscale 주소(100.x)나 Tailscale 이름인지 */
export const isTailscaleHost = (host: string): boolean =>
  host.startsWith('100.') || host.endsWith('.ts.net') || TAILSCALE_NAMES.includes(host.toLowerCase())

/** 꺼진 Tailscale 기기의 주소인지 */
export const isOfflineDevice = (ip: string): boolean =>
  readTailscale().devices.some((d) => d.ip === ip && !d.online)

export const tailscaleChannel = channel(readTailscale)

export const importFrom: InfraDeskApi['importFrom'] = {
  async sshConfig() {
    await delay()
    if (state.sshConfigMissing) return fail('not-found', '~/.ssh/config 파일이 없어요')
    return ok(sshHosts())
  },
  tailscale: (cb) => tailscaleChannel.subscribe(cb)
}
