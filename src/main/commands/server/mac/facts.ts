// macOS에서 읽는 조각. /proc가 없다
export const FACTS: readonly string[] = [
  'if command -v sw_vers >/dev/null 2>&1; then echo "mac=$(sw_vers -productName) $(sw_vers -productVersion)"; echo "boot=$(sysctl -n kern.boottime)"; echo "now=$(date +%s)"; fi'
]
