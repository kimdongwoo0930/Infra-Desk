// 서버가 답한 글을 읽는다. 이상한 글은 그 값만 빠지고, 잘린 글은 통째로 버린다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { devicesMax, disksMax } from '../../src/main/config/monitoring'
import { parseLinuxDisks, parseMacDisks } from '../../src/main/monitoring/parseDisks'
import { parseLinux } from '../../src/main/monitoring/parseLinux'
import { parseMac } from '../../src/main/monitoring/parseMac'
import { ALPINE, DEBIAN, iface, linuxText, MAC_FAST, MAC_SLOW, ROCKY, UBUNTU, wrap } from './samples'

const names = (map?: Map<string, unknown>): string[] => [...(map?.keys() ?? [])]

test('우분투: CPU, 메모리, swap, 물리 장치만', () => {
  const got = parseLinux(linuxText(UBUNTU))!
  assert.deepEqual([got.cores, got.time, got.uptime, got.load], [4, 586.85, 586.85, [0.71, 0.3, 0.15]])
  assert.deepEqual(got.cpuTicks, { total: 4524 + 1 + 3030 + 225148 + 825 + 145, idle: 225148, iowait: 825, steal: 0 })
  assert.deepEqual(got.memory, { total: 16367500 * 1024, used: (16367500 - 15238804) * 1024 })
  assert.deepEqual(got.swap, { total: 3145724 * 1024, used: 0 })
  assert.deepEqual([...got.net!], [['eth0', [83235845, 569769]]])
  assert.deepEqual([...got.disk!], [['sda', [1290294 * 512, 8651147 * 512]]])
  assert.deepEqual(got.tcp, { out: 8268, retrans: 0 })
  assert.equal(got.bootId, '00000000-1111-2222-3333-444444444444')
})

test('steal과 guest, swap을 쓰는 중, docker·tailscale이 있는 서버', () => {
  const got = parseLinux(
    linuxText({
      ...UBUNTU,
      stat: 'cpu  1000 20 300 8000 100 0 40 500 7 0\ncpu0 1000 20 300 8000 100 0 40 500 7 0',
      meminfo: UBUNTU.meminfo.replace(/SwapFree: +\d+/, 'SwapFree: 3045724'),
      dev: [UBUNTU.dev, iface('docker0', 70, 80), iface('veth1a2b', 90, 100), iface('tailscale0', 1234, 5678)].join('\n'),
      extra: 'nic=eth0\ndisk=sda'
    })
  )!
  // guest(7)는 user에 든 것이라 다시 더하지 않는다
  assert.deepEqual(got.cpuTicks, { total: 1000 + 20 + 300 + 8000 + 100 + 40 + 500, idle: 8000, iowait: 100, steal: 500 })
  assert.equal(got.swap!.used, 100000 * 1024)
  assert.deepEqual(names(got.net), ['eth0'])
})

test('데비안, 알파인, 록키', () => {
  const debian = parseLinux(linuxText(DEBIAN))!
  assert.deepEqual([debian.cores, names(debian.net), names(debian.disk), debian.swap], [1, ['ens3'], ['vda'], { total: 0, used: 0 }])
  const alpine = parseLinux(linuxText(ALPINE))!
  assert.deepEqual([alpine.cores, names(alpine.net), names(alpine.disk)], [4, ['eth0'], ['nvme0n1']])
  assert.equal(alpine.memory!.used, (16366484 - 15172508) * 1024)
  // MemAvailable이 없으면 Free+Buffers+Cached. 물리 장치를 모르면 lo만 빼고, 디스크는 없다
  const old = parseLinux(linuxText({ ...ALPINE, meminfo: ALPINE.meminfo.replace(/\nMemAvailable:[^\n]*/, ''), extra: '' }))!
  assert.equal(old.memory!.used, (16366484 - 13402828 - 83108 - 1936388) * 1024)
  assert.deepEqual([names(old.net), old.disk], [['eth0'], undefined])
  // LVM(dm-0)은 물리 디스크를 또 지난다. 물리 NIC가 둘
  const rocky = parseLinux(
    linuxText({
      ...ROCKY,
      dev: [ROCKY.dev, iface('eth1', 30, 40)].join('\n'),
      diskstats: `${ROCKY.diskstats}\n 253       0 dm-0 80 0 1800 8 30 0 800 18 0 28 28 0 0 0 0 0 0`,
      extra: 'nic=eth0\nnic=eth1\ndisk=nvme0n1'
    })
  )!
  assert.deepEqual([names(rocky.net), names(rocky.disk)], [['eth0', 'eth1'], ['nvme0n1']])
})

test('빈 글, 잘린 글, 다른 글', () => {
  for (const bad of ['', 'hello', '@@infradesk:begin\n/proc/uptime:1.0 2.0\n']) {
    assert.equal(parseLinux(bad), undefined, bad)
    assert.equal(parseMac(bad), undefined, bad)
    assert.equal(parseLinuxDisks(bad), undefined, bad)
    assert.equal(parseMacDisks(bad), undefined, bad)
  }
  assert.deepEqual(parseLinux(wrap('')), {})
  assert.deepEqual(parseMac(wrap('')), {})
  // 앞뒤에 셸 설정이 찍은 글
  assert.equal(parseLinux(`motd\n${linuxText(UBUNTU)}bye\n`)!.cores, 4)
})

test('빠진 줄, 뒤섞인 줄, 아주 큰 수, 숫자가 아닌 것', () => {
  const lines = linuxText(UBUNTU).split('\n')
  const ends = [lines[0]!, ...lines.slice(1, -2).reverse(), ...lines.slice(-2)].join('\n')
  const mixed = parseLinux(ends)!
  assert.deepEqual([mixed.cores, mixed.memory?.total], [4, 16367500 * 1024])
  const broken = parseLinux(
    wrap(
      [
        '/proc/stat:cpu  99999999999999999999 1 1 1',
        '/proc/meminfo:MemTotal:       99999999999999999999 kB',
        '/proc/net/dev:  eth0: 1e9 0 0 0 0 0 0 0 -5 0',
        '/proc/uptime:NaN Infinity',
        '/proc/loadavg:a b c',
        '/proc/net/snmp:Tcp: OutSegs RetransSegs',
        '/proc/sys/kernel/random/boot_id:<script>',
        '/proc/diskstats:8 0 sda',
        'disk=sda'
      ].join('\n')
    )
  )!
  assert.deepEqual(broken, {})
  // 이름에 있는 제어 문자는 빠지고 길면 자른다
  const odd = parseLinux(wrap(`/proc/net/dev:  e\x1b\u202e${'x'.repeat(100)}: 1 0 0 0 0 0 0 0 2 0`))!
  assert.ok(names(odd.net)[0]!.length <= 33 && !/[\x1b\u202e]/.test(names(odd.net)[0]!))
  const many = Array.from({ length: 500 }, (_, i) => `/proc/net/dev:eth${i}: 1 0 0 0 0 0 0 0 2 0`).join('\n')
  assert.equal(parseLinux(wrap(many))!.net!.size, devicesMax)
})

test('맥: 1초 잰 CPU, 활성 상태 보기와 같은 메모리, en의 Link 줄만', () => {
  const got = parseMac(MAC_FAST)!
  assert.deepEqual([got.cores, got.cpuPercent, got.load], [12, 10, [2.25, 1.85, 1.81]])
  assert.equal(got.time, 96848439.067932)
  assert.deepEqual(got.memory, { total: 38654705664, used: (1262758 - 50700 + 199524 + 229123) * 16384 })
  assert.deepEqual(got.swap, { total: 1073741824, used: Math.round(642.31 * 1024 * 1024) })
  assert.deepEqual([...got.net!], [['en1', [0, 0]], ['en0', [57764738723, 7689878101]], ['en8', [500, 600]]])
  assert.deepEqual([...got.diskTotal!], [['disk0', Math.round(2581812.54 * 1024 * 1024)], ['disk4', Math.round(287.64 * 1024 * 1024)]])
  // iostat의 둘째 줄이 없으면 CPU는 없다(첫 줄은 켜진 뒤의 평균)
  assert.equal(parseMac(MAC_FAST.replace('\n  7  3 90  2.25 1.85 1.81', ''))!.cpuPercent, undefined)
})

test('리눅스의 디스크', () => {
  const got = parseLinuxDisks(
    wrap(
      [
        'fs ext4 / 4096 4096 1000 400 300 100 40',
        // 블록 수의 단위는 조각 크기
        'fs btrfs /mnt/a\\040b\\012c 1048576 4096 1000 400 400 0 0',
        'fs xfs /mnt/한글 4096 ? 10 1 1 5 5',
        'fs xfs /mnt/unread ',
        'fs xfs /mnt/huge 4096 4096 99999999999999999999 1 1 1 1',
        'fs xfs /mnt/zero 4096 4096 0 0 0 0 0',
        'fs xfs /mnt/more-free 4096 4096 10 20 20 1 1',
        'junk'
      ].join('\n')
    )
  )!
  assert.deepEqual(got, [
    { mount: '/', total: 4096000, used: 600 * 4096, available: 300 * 4096, inodes: { total: 100, used: 60 } },
    { mount: '/mnt/a bc', total: 4096000, used: 600 * 4096, available: 400 * 4096 },
    { mount: '/mnt/한글', total: 40960, used: 36864, available: 4096, inodes: { total: 5, used: 0 } }
  ])
  const many = Array.from({ length: 100 }, (_, i) => `fs ext4 /m${i} 4096 4096 10 1 1 1 1`).join('\n')
  assert.equal(parseLinuxDisks(wrap(many))!.length, disksMax)
})

test('맥의 디스크: "/"는 Data의 값, 읽기 전용과 /System/Volumes와 같은 그릇은 빼고', () => {
  const got = parseMacDisks(MAC_SLOW)!
  assert.deepEqual(
    got.map((d) => d.mount),
    ['/', '/Volumes/외장 디스크', '/Volumes/twolines', '/Volumes/Other']
  )
  const kb = 1024
  assert.deepEqual(got[0], { mount: '/', total: 482797652 * kb, used: (482797652 - 154423020) * kb, available: 154423020 * kb, inodes: { total: 2995888 + 1544230200, used: 2995888 } })
  // APFS가 아니면 df의 쓴 양
  assert.deepEqual([got[1]!.used, got[1]!.available], [250000 * kb, 750000 * kb])
  assert.equal(got[2]!.inodes, undefined)
})

test('한 자리에 두 번 붙인 것은 위의 것 하나', () => {
  const out = ['@@infradesk:begin', 'fs ext4 /data 4096 4096 1000 900 900 0 0', 'fs xfs /data 4096 4096 2000 100 100 0 0', '@@infradesk:end'].join('\n')
  assert.deepEqual(parseLinuxDisks(out)!.map((d) => [d.mount, d.total]), [['/data', 2000 * 4096]])
})
