// 서버가 일부러 만든 글: 아주 긴 줄과 되풀이에도 앱이 멈칫하지 않고, 이름에 든 표시에 속지 않는다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lineMaxChars, readMaxBytes } from '../../src/main/config/monitoring'
import { parseLinuxDisks, parseMacDisks } from '../../src/main/monitoring/parseDisks'
import { parseLinux } from '../../src/main/monitoring/parseLinux'
import { parseMac } from '../../src/main/monitoring/parseMac'
import { wrap } from './samples'

const size = readMaxBytes - 400
const fill = (unit: string, length = size): string => unit.repeat(Math.ceil(length / unit.length)).slice(0, length)
/** 상한 바로 아래 길이의 줄 여럿. 긴 줄을 버리는 것에 기대지 않고도 빨라야 한다 */
const lines = (head: string, unit: string): string => fill(`${head}${fill(unit, lineMaxChars - head.length)}\n`)

const row = '/dev/disk1 9 1 8 1% 1 1 1% /a'
const shapes: Record<string, string> = {}
for (const [name, unit] of Object.entries({ 빈칸: ' ', 숫자: ' 1', 점: '1.', 괄호: ' (', 이름: '/dev/disk1 on x (', 표시: '@@infradesk:begin ', 칸: '@@df ' })) {
  for (const [where, head] of Object.entries({
    df: `@@mount\n@@df\n${row}\nx`,
    mount: '@@mount\n/dev/disk1 on x',
    vm: '@@vm\nAnonymous pages:',
    sysctl: '@@sysctl\nvm.loadavg: {',
    swap: '@@sysctl\nvm.swapusage: total = ',
    net: '@@net\nen0',
    proc: '/proc/meminfo:MemTotal:',
    stat: '/proc/stat:cpu  ',
    fs: 'fs ext4 /'
  })) {
    shapes[`${where} ${name} 한 줄`] = `${head}${fill(unit, size - head.length)}`
    const [last, ...before] = head.split('\n').reverse()
    shapes[`${where} ${name} 여러 줄`] = `${before.reverse().join('\n')}\n${lines(last!, unit)}`
  }
}
for (const [name, text] of Object.entries({ 줄바꿈: '\n', 장치: '/dev/disk1 on x\n', 열린괄호: '/dev/disk1 on x (\n', 짧은df: `${row}\nx 1 1 1\n`, 칸: '@@\n', 끝표시: '@@infradesk:end \n' })) shapes[name] = `@@mount\n${fill(text, size / 2)}\n@@df\n${fill(text, size / 2)}`

test('256KB의 나쁜 글을 파서마다 50ms 안에', () => {
  let slowest = ['', 0] as [string, number]
  for (const [name, text] of Object.entries(shapes)) {
    const wrapped = wrap(text)
    for (const [parser, parse] of Object.entries({ parseLinux, parseMac, parseLinuxDisks, parseMacDisks })) {
      const began = performance.now()
      parse(wrapped)
      const ms = performance.now() - began
      if (ms > slowest[1]) slowest = [`${parser} ${name}`, ms]
    }
  }
  assert.ok(slowest[1] < 50, `${slowest[0]}: ${slowest[1].toFixed(0)}ms`)
})

test('표시는 한 줄 전체일 때만: 이름에 든 끝 표시와 칸 표시가 뒤의 디스크를 가리지 않는다', () => {
  const linux = parseLinuxDisks(wrap('fs ext4 /a@@infradesk:end 4096 4096 10 5 5 0 0\nfs ext4 /b@@infradesk:begin 4096 4096 10 5 5 0 0\nfs ext4 /c 4096 4096 10 5 5 0 0'))!
  assert.deepEqual(linux.map((d) => d.mount), ['/a@@infradesk:end', '/b@@infradesk:begin', '/c'])
  const mac = parseMacDisks(
    wrap(
      [
        '@@mount',
        '/dev/disk2s1 on /Volumes/x @@infradesk:end (hfs, local)',
        '/dev/disk3s1 on /Volumes/y',
        '@@other (hfs, local, read-only)',
        '/dev/disk4s1 on /Volumes/z (hfs, local)',
        '@@df',
        '/dev/disk2s1 10 5 5 50% 1 1 50% /Volumes/x @@infradesk:end',
        '/dev/disk3s1 10 5 5 50% 1 1 50% /Volumes/y',
        '@@other',
        '/dev/disk4s1 10 5 5 50% 1 1 50% /Volumes/z'
      ].join('\n')
    )
  )!
  // 읽기 전용인 y는 빠지고, 이름의 줄바꿈은 지워진다
  assert.deepEqual(mac.map((d) => d.mount), ['/Volumes/x @@infradesk:end', '/Volumes/z'])
})
