// "s 번호 CPU% 메모리 / 상한". docker의 CPU는 코어 하나가 100%라서 서버의 코어 수로 나눠 서버 전체에서의 몫으로 한다
// (많이 쓰는 프로그램과 같은 뜻)
import type { ContainerUsage } from '../../../shared/models/containers'
import { containersMax } from '../../config/containers'
import type { Used } from '../tool'
import { body } from './answer'

const UNITS: Record<string, number> = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4 }
const LINE = /^s ([0-9a-f]{64}) (\S{1,32}) (\S{1,32}) \/ (\S{1,32})$/

function bytes(text: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?(?:e\+?\d+)?)([A-Za-z]{1,3})$/.exec(text)
  const unit = match && UNITS[match[2]!]
  const value = unit ? Number(match[1]) * unit : Number.NaN
  return Number.isFinite(value) && value <= Number.MAX_SAFE_INTEGER ? Math.round(value) : undefined
}

export function readStats(stdout: string): Used | undefined {
  const lines = body(stdout)
  if (!lines) return undefined
  for (const problem of ['untrusted', 'slow', 'gone'] as const) if (lines.includes(problem)) return { usage: [], problem }
  let cores = 0
  const usage: ContainerUsage[] = []
  for (const line of lines) {
    const head = /^cores (\d{1,5})$/.exec(line)
    if (head) cores = Number(head[1])
    const match = usage.length < containersMax ? LINE.exec(line) : null
    if (!match) continue
    const [, id, cpu, used, limit] = match as unknown as [string, string, string, string, string]
    const percent = /^\d+(\.\d+)?%$/.test(cpu) ? Number(cpu.slice(0, -1)) : Number.NaN
    const memory = bytes(used)
    const most = bytes(limit)
    usage.push({
      id,
      ...(cores > 0 && Number.isFinite(percent) && { cpuPercent: Math.min(100, percent / cores) }),
      // 멈춘 컨테이너는 "0B / 0B"
      ...(memory !== undefined && { memoryBytes: memory }),
      ...(most !== undefined && most > 0 && { memoryLimitBytes: most })
    })
  }
  return { usage }
}
