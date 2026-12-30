// macOS의 빠른 읽기. CPU는 iostat이 1초를 재는 동안 나머지를 같이 읽는다

/** iostat의 글은 파이프에서 기다리다가 맨 끝의 cat으로 나온다. 디스크 칸은 -n 0으로 없앤다 */
export const FAST: readonly string[] = [
  [
    'iostat -n 0 -C -w 1 -c 2 | {',
    'echo @@vm; vm_stat;',
    'echo @@sysctl; sysctl hw.memsize hw.ncpu vm.swapusage vm.loadavg kern.bootsessionuuid kern.monotonicclock_usecs;',
    'echo @@net; netstat -ibn;',
    'echo @@disk; iostat -Id -n 32;',
    'echo @@cpu; cat; }'
  ].join(' ')
]
