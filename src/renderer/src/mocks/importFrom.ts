import type { InfraDeskApi } from '../../../shared/api'
import type { SshConfigHost, TailscaleDevice, TailscaleState } from '../../../shared/models'
import { channel, delay, ok, sameName, state } from './store'
import { DAY } from './timing'

const added = (name: string): boolean => state.servers.some((s) => sameName(s.name, name))

function sshHosts(): SshConfigHost[] {
  const host = (alias: string, address: string, user: string, auth: string, keyMissing = false): SshConfigHost => ({
    alias,
    host: address,
    port: 22,
    user,
    auth,
    keyMissing,
    selectable: alias === 'github.com' ? 'not-a-server' : added(alias) ? 'already-added' : 'yes'
  })
  return [
    host('oci-a1', '129.154.52.10', 'ubuntu', '키 · ~/.ssh/oci_a1'),
    host('oci-a2', '129.154.60.211', 'ubuntu', '키 · ~/.ssh/oci_a1'),
    host('raspberrypi', '192.168.0.31', 'pi', 'ssh-agent · 1Password'),
    host('old-vps', '45.32.11.8', 'root', '키 · ~/.ssh/vps_rsa', true),
    host('mac-mini', '192.168.0.10', 'dongwoo', '키 · ~/.ssh/id_ed25519'),
    host('github.com', 'github.com', 'git', '키')
  ]
}

function readTailscale(): TailscaleState {
  const tailnet = 'tail3f2a.ts.net'
  if (!state.tailscaleRunning) return { running: false, tailnet, devices: [], hiddenMobile: 0 }
  const device = (name: string, ip: string, os: string, online: boolean, ssh: boolean): TailscaleDevice => ({
    name,
    ip,
    os,
    online,
    ssh,
    selectable: name === 'dongwoo-mbp' ? 'this-device' : added(name) ? 'already-added' : 'yes'
  })
  return {
    running: true,
    tailnet,
    hiddenMobile: 2,
    devices: [
      device('oci-a1', '100.88.3.17', 'Linux', true, true),
      device('home-nas', '100.74.20.6', 'Linux', true, false),
      { ...device('raspberrypi', '100.70.5.9', 'Linux', false, true), lastSeenAt: Date.now() - 3 * DAY },
      device('discord-bot', '100.101.12.4', 'Linux', true, false),
      device('dongwoo-mbp', '100.64.0.2', 'macOS', true, false)
    ]
  }
}

export const tailscaleChannel = channel(readTailscale)

export const importFrom: InfraDeskApi['importFrom'] = {
  async sshConfig() {
    await delay()
    return ok(sshHosts())
  },
  tailscale: (cb) => tailscaleChannel.subscribe(cb)
}
