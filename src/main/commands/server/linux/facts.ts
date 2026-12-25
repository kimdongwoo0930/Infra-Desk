// 리눅스(busybox 포함)에서 읽는 조각
export const FACTS: readonly string[] = [
  'if [ -r /etc/os-release ]; then grep "^PRETTY_NAME=" /etc/os-release; fi',
  'if [ -r /proc/uptime ]; then echo "uptime=$(cat /proc/uptime)"; fi'
]
