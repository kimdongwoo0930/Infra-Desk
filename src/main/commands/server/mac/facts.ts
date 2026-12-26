// macOS에서 읽는 조각. /proc가 없다
export const FACTS: readonly string[] = [
  'if command -v sw_vers >/dev/null 2>&1; then echo "mac=$(sw_vers -productName) $(sw_vers -productVersion)"; echo "boot=$(sysctl -n kern.boottime)"; echo "now=$(date +%s)"; fi'
]

/** 위의 sw_vers가 답한 서버만 OS 이름이 이렇게 온다 */
export const isMacOs = (os: string): boolean => /^(macOS|Mac OS X)\b/.test(os)
