import { printable } from '../../../shared/rules/text'
import type { Probe } from '../tool'
import { body } from './answer'

const VERSION = /^version ([0-9][0-9A-Za-z.+~-]{0,39}) ([0-9][0-9A-Za-z.+~-]{0,39})$/
/** 서버에 다시 넣을 값이라 안 보이는 글자가 있으면 쓰지 않는다 */
const value = (text: string): string | undefined => (text.length <= 300 && printable(text) === text ? text : undefined)

export function readProbe(stdout: string): Probe | undefined {
  const lines = body(stdout)
  if (!lines) return undefined
  const probe: Probe = { root: false, podman: false, untrusted: false }
  for (const line of lines) {
    const space = line.indexOf(' ')
    const key = space < 0 ? line : line.slice(0, space)
    const rest = space < 0 ? '' : line.slice(space + 1)
    if (key === 'root') probe.root = true
    else if (key === 'podman') probe.podman = true
    else if (key === 'untrusted') probe.untrusted = true
    else if (key === 'slow') probe.why = 'slow'
    else if (key === 'notimeout') probe.why = 'no-timeout'
    else if (key === 'docker' && rest.startsWith('/')) probe.path = value(rest)
    else if (key === 'host') probe.host = value(rest)
    else if (key === 'why') probe.why = rest === 'denied' || rest === 'down' ? rest : 'other'
    else {
      const version = VERSION.exec(line)
      if (version) [, probe.client, probe.server] = version
    }
  }
  return probe
}
