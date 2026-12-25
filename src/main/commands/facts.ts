// 서버 정보: OS, 아키텍처, hostname, 업타임. 읽기 명령 한 번. Linux(busybox 포함)와 macOS
import { printable } from '../../shared/rules/text'
import type { Command } from './run'
import { daySec, hourSec, minuteSec } from '../../shared/config/time'
import { factValueMaxChars } from '../config/ssh'

const BEGIN = '@@infradesk:begin'
const END = '@@infradesk:end'

/**
 * 로그인 셸이 fish나 csh여도 되게 /bin/sh -c '…' 한 줄로 보낸다.
 * 따옴표 안에는 ' \ ! 와 줄바꿈을 쓰지 않는다 (fish와 csh가 다르게 읽는다)
 */
const SCRIPT = [
  'export LC_ALL=C PATH="$PATH:/usr/bin:/bin:/usr/sbin:/sbin"',
  `echo ${BEGIN}`,
  'echo "kernel=$(uname -s)"',
  'echo "release=$(uname -r)"',
  'echo "arch=$(uname -m)"',
  'echo "hostname=$(uname -n)"',
  'if [ -r /etc/os-release ]; then grep "^PRETTY_NAME=" /etc/os-release; fi',
  'if [ -r /proc/uptime ]; then echo "uptime=$(cat /proc/uptime)"; fi',
  'if command -v sw_vers >/dev/null 2>&1; then echo "mac=$(sw_vers -productName) $(sw_vers -productVersion)"; echo "boot=$(sysctl -n kern.boottime)"; echo "now=$(date +%s)"; fi',
  `echo ${END}`
].join('; ')

/** OS, 아키텍처, hostname, 업타임을 읽는다. 결과는 parseFacts가 읽는다 */
export const FACTS_COMMAND: Command = { label: '서버 정보 읽기', text: `/bin/sh -c '${SCRIPT}'`, requester: 'app', risk: 'read' }

export interface Facts {
  hostname: string
  os: string
  arch: string
  /** 켜진 지 몇 초. 모르면 undefined */
  uptime?: number
}

/** 서버가 준 글. 제어 문자와 방향을 바꾸는 글자를 빼고 자른다 */
const clean = (text: string): string =>
  [...printable(text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, ''))].slice(0, factValueMaxChars).join('').trim()

const NAME = /^[A-Za-z0-9._-]*/
const OS_NAME = /^[A-Za-z0-9 ._()/+-]*/
const upTo = (allowed: RegExp, text: string): string => allowed.exec(text)![0].trim()

/** 표시 사이의 글만 본다. 셸이 앞뒤에 찍는 글(.bashrc의 echo 등)은 버린다. 못 읽으면 undefined */
export function parseFacts(stdout: string): Facts | undefined {
  const from = stdout.lastIndexOf(BEGIN)
  const to = stdout.indexOf(END, from)
  if (from < 0 || to < 0) return undefined
  const found = new Map<string, string>()
  for (const line of stdout.slice(from + BEGIN.length, to).split('\n')) {
    const at = line.indexOf('=')
    if (at > 0) found.set(line.slice(0, at), line.slice(at + 1))
  }
  const value = (key: string): string => clean(found.get(key) ?? '')
  const kernel = value('kernel')
  // 서버가 결과 줄에 문장을 끼워 넣지 못하게 정한 글자까지만. hostname이 한글이면 그것만 뺀다
  const hostname = upTo(NAME, value('hostname'))
  const arch = upTo(NAME, value('arch'))
  if (!kernel || !arch) return undefined

  const pretty = clean((found.get('PRETTY_NAME') ?? '').trim().replace(/^(["'])(.*)\1$/, '$2'))
  const os = upTo(OS_NAME, value('mac') || pretty || clean(`${kernel} ${value('release')}`))

  const boot = /sec = (\d+)/.exec(value('boot'))?.[1]
  const seconds = found.has('uptime')
    ? Number.parseFloat(value('uptime'))
    : boot
      ? Number(value('now')) - Number(boot)
      : Number.NaN
  const uptime = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : undefined
  return { hostname, os, arch, ...(uptime !== undefined && { uptime }) }
}

function duration(seconds: number): string {
  if (seconds >= daySec) return `${Math.floor(seconds / daySec)}일`
  if (seconds >= hourSec) return `${Math.floor(seconds / hourSec)}시간`
  return `${Math.floor(seconds / minuteSec)}분`
}

export const describeFacts = ({ hostname, os, arch, uptime }: Facts): string =>
  [hostname, os, arch, ...(uptime === undefined ? [] : [`업타임 ${duration(uptime)}`])].filter(Boolean).join(' · ')
