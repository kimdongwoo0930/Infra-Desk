// 리눅스(busybox 포함)의 빠른 읽기. 띄우는 프로세스는 grep 하나다. 나머지는 셸이 스스로 한다

/** 줄마다 "파일:내용"으로 온다. intr, softirq 줄은 코어가 많으면 아주 길어서 뺀다 */
const FILES = [
  '/proc/stat',
  '/proc/meminfo',
  '/proc/net/dev',
  '/proc/diskstats',
  '/proc/net/snmp',
  '/proc/loadavg',
  '/proc/uptime',
  '/proc/sys/kernel/random/boot_id'
]

/** device 링크가 있는 것이 물리 장치다(가상 머신의 virtio 포함) */
const physical = (folder: string, key: string): string =>
  `for d in ${folder}/*/device; do if [ -e "$d" ]; then n=\${d%/device}; echo "${key}=\${n##*/}"; fi; done`

export const FAST: readonly string[] = [
  `grep -H -v -e "^intr " -e "^softirq " ${FILES.join(' ')} 2>/dev/null`,
  physical('/sys/class/net', 'nic'),
  physical('/sys/block', 'disk')
]
