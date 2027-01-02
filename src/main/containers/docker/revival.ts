// 지우기 전에 읽은 것. 이름의 모양이 아닌 것과 모르는 낱말은 버린다
import { ENV_NAME } from '../../../shared/rules/runSpec'
import { runEnvMax, runPortsMax } from '../../../shared/config/limits'
import type { Revival } from '../tool'
import { body } from './answer'

export const MISSING_WORDS: readonly string[] = ['privileged', 'cap-add', 'cap-drop', 'device', 'gpu', 'pid', 'ipc', 'uts', 'userns', 'memory', 'cpu', 'add-host', 'dns', 'log', 'security-opt', 'sysctl', 'shm-size', 'tmpfs', 'ulimit', 'read-only', 'group-add', 'init', 'runtime', 'link', 'volumes-from', 'auto-remove', 'tty', 'hostname', 'entrypoint', 'user', 'workdir', 'healthcheck']

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** 끝까지 읽지 못했으면 undefined: 모르는 것으로 둔다 */
export function readRevival(stdout: string): Revival | undefined {
  const lines = body(stdout)
  if (!lines?.includes('ok')) return undefined
  const base = lines.find((line) => line.startsWith('p '))
  let fields: unknown
  try {
    fields = JSON.parse(base?.slice(2) ?? '')
  } catch {
    return undefined
  }
  if (!isRecord(fields)) return undefined
  const ports: Revival['ports'] = []
  for (const [key, bindings] of Object.entries(isRecord(fields['ports']) ? fields['ports'] : {})) {
    const found = /^(\d{1,5})\/(tcp|udp)$/.exec(key)
    if (!found || !Array.isArray(bindings)) continue
    for (const binding of bindings) {
      if (!isRecord(binding) || ports.length >= runPortsMax) continue
      const ip = binding['HostIp']
      const host = binding['HostPort']
      if (typeof ip !== 'string' || typeof host !== 'string' || !/^[0-9A-Fa-f.:]{0,45}$/.test(ip) || !/^\d{0,5}$/.test(host)) continue
      ports.push({ container: Number(found[1]), proto: found[2] as 'tcp' | 'udp', ip, host })
    }
  }
  const flags = lines.find((line) => line.startsWith('f '))?.slice(2).trim() ?? ''
  const words = [...flags.split(' '), ...lines.flatMap((line) => (line.startsWith('x ') ? [line.slice(2)] : []))]
  const network = typeof fields['network'] === 'string' ? fields['network'] : ''
  return {
    ports,
    env: [...new Set(lines.flatMap((line) => (line.startsWith('e ') && ENV_NAME.test(line.slice(2)) && line.length <= 202 ? [line.slice(2)] : [])))].slice(0, runEnvMax),
    missing: MISSING_WORDS.filter((word) => word !== 'command' && words.includes(word)),
    ...(words.includes('command') && { command: true as const }),
    ...(flags === '?' && { unsure: true as const }),
    ...(network === 'host' && { host: true as const })
  }
}
