// 서버가 답하는 글의 견본. 이름, 호스트 이름, 주소, 일련번호는 지어낸 것이다.
// MAC_*는 macOS 26.7의 진짜 출력에서 그런 것만 바꾼 것. 리눅스의 것은 배포판마다의 모양(칸의 수, 빠진 줄)대로 만든 것이고,
// 진짜 출력은 test/sudo-distro/monitoring.test.ts가 배포판마다 읽는다

export const wrap = (lines: string): string => `@@infradesk:begin\n${lines}\n@@infradesk:end\n`

const prefix = (file: string, text: string): string => text.split('\n').map((line) => `/proc/${file}:${line}`).join('\n')

export interface Linux {
  stat: string
  meminfo: string
  dev: string
  diskstats: string
  snmp: string
  extra: string
}

const fast = ({ stat, meminfo, dev, diskstats, snmp, extra }: Linux): string =>
  wrap(
    [
      prefix('stat', stat),
      prefix('meminfo', meminfo),
      prefix('net/dev', dev),
      prefix('diskstats', diskstats),
      prefix('net/snmp', snmp),
      prefix('loadavg', '0.52 0.58 0.59 1/389 12345'),
      prefix('uptime', '350735.47 1301413.02'),
      prefix('sys/kernel/random/boot_id', '00000000-1111-2222-3333-444444444444'),
      extra
    ].join('\n')
  )

const DEV_HEAD = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed`
const iface = (name: string, rx: number, tx: number): string => `${name.padStart(6)}: ${rx} 100 0 0 0 0 0 0 ${tx} 90 0 0 0 0 0 0`
const SNMP = `Ip: Forwarding DefaultTTL InReceives
Ip: 1 64 1000
Tcp: RtoAlgorithm RtoMin RtoMax MaxConn ActiveOpens PassiveOpens AttemptFails EstabResets CurrEstab InSegs OutSegs RetransSegs InErrs OutRsts InCsumErrors
Tcp: 1 200 120000 -1 100 200 3 4 5 9000 8000 80 0 6 0
Udp: InDatagrams NoPorts
Udp: 5 0`

/** 우분투 24.04, OCI의 ARM. docker와 tailscale이 있다 */
export const UBUNTU: Linux = {
  stat: `cpu  1000 20 300 8000 100 0 40 500 7 0
cpu0 500 10 150 4000 50 0 20 250 4 0
cpu1 500 10 150 4000 50 0 20 250 3 0
ctxt 115315
btime 1795000000
processes 2905
procs_running 1
procs_blocked 0`,
  meminfo: `MemTotal:       24520000 kB
MemFree:         1000000 kB
MemAvailable:   20520000 kB
Buffers:          200000 kB
Cached:          3000000 kB
SwapCached:            0 kB
SwapTotal:       4194300 kB
SwapFree:        4094300 kB
HugePages_Total:       0`,
  dev: [DEV_HEAD, iface('lo', 111, 111), iface('enp0s6', 5000000, 3000000), iface('docker0', 70, 80), iface('veth1a2b', 90, 100), iface('tailscale0', 1234, 5678)].join('\n'),
  diskstats: `   7       0 loop0 10 0 80 1 0 0 0 0 0 1 1 0 0 0 0 0 0
   8       0 sda 2000 0 160000 500 1000 0 80000 900 0 800 1400 0 0 0 0 10 5
   8       1 sda1 1900 0 150000 480 990 0 79000 890 0 790 1370 0 0 0 0 0 0`,
  snmp: SNMP,
  extra: 'nic=enp0s6\ndisk=sda'
}

/** 데비안 12, 디스크 줄의 칸이 더 적은 커널 */
export const DEBIAN: Linux = {
  stat: `cpu  2255 34 2290 22625 563 290 127 0 0 0
cpu0 2255 34 2290 22625 563 290 127 0 0 0`,
  meminfo: `MemTotal:        2013232 kB
MemFree:          300000 kB
MemAvailable:    1500000 kB
SwapTotal:             0 kB
SwapFree:              0 kB`,
  dev: [DEV_HEAD, iface('lo', 1, 1), iface('ens3', 800, 900)].join('\n'),
  diskstats: ' 254       0 vda 100 0 4000 10 50 0 2000 20 0 30 30',
  snmp: SNMP,
  extra: 'nic=ens3\ndisk=vda'
}

/** 알파인(busybox). 컨테이너 안이라 물리 장치가 없다 */
export const ALPINE: Linux = {
  stat: `cpu  100 0 100 800 0 0 0 0 0 0
cpu0 100 0 100 800 0 0 0 0 0 0`,
  meminfo: `MemTotal:        1000000 kB
MemFree:          500000 kB
Buffers:          100000 kB
Cached:           200000 kB
SwapTotal:             0 kB
SwapFree:              0 kB`,
  dev: [DEV_HEAD, iface('lo', 1, 1), iface('eth0', 4000, 2000)].join('\n'),
  diskstats: ' 253       0 vda 1 0 8 0 1 0 8 0 0 0 0 0 0 0 0',
  snmp: SNMP,
  extra: ''
}

/** 록키 9. LVM(dm-0)은 물리 디스크를 또 지난다 */
export const ROCKY: Linux = {
  stat: `cpu  4000 0 2000 90000 10 20 30 0 0 0
cpu0 4000 0 2000 90000 10 20 30 0 0 0
intr-like line that is not known`,
  meminfo: `MemTotal:        4000000 kB
MemFree:         1000000 kB
MemAvailable:    3000000 kB
SwapTotal:       2097148 kB
SwapFree:        2097148 kB`,
  dev: [DEV_HEAD, iface('lo', 1, 1), iface('eth0', 10, 20), iface('eth1', 30, 40)].join('\n'),
  diskstats: ` 259       0 nvme0n1 100 0 2000 10 50 0 1000 20 0 30 30 0 0 0 0 0 0
 259       1 nvme0n1p1 90 0 1900 9 40 0 900 19 0 29 29 0 0 0 0 0 0
 253       0 dm-0 80 0 1800 8 30 0 800 18 0 28 28 0 0 0 0 0 0`,
  snmp: SNMP,
  extra: 'nic=eth0\nnic=eth1\ndisk=nvme0n1'
}

export const linuxText = fast

export const MAC_FAST = wrap(`@@vm
Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    22487.
Pages active:                                 919395.
Pages inactive:                               929191.
Pages speculative:                             16909.
Pages throttled:                                   0.
Pages wired down:                             199524.
Pages purgeable:                               50700.
"Translation faults":                     5908957292.
Anonymous pages:                             1262758.
Pages stored in compressor:                   666784.
Pages occupied by compressor:                 229123.
Swapouts:                                      42132.
@@sysctl
hw.memsize: 38654705664
hw.ncpu: 12
vm.swapusage: total = 1024.00M  used = 642.31M  free = 381.69M  (encrypted)
vm.loadavg: { 2.25 1.85 1.81 }
kern.bootsessionuuid: 00000000-AAAA-BBBB-CCCC-000000000000
kern.monotonicclock_usecs: 96848439067932 37182580240506
@@net
Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
lo0        16384 <Link#1>                      319944239     0 449756804835 319944239     0 449756804835     0
lo0        16384 127           127.0.0.1       319944239     - 449756804835 319944239     - 449756804835     -
gif0*      1280  <Link#2>                             0     0          0        0     0          0     0
anpi0      1500  <Link#5>    02:00:00:00:00:01        0     0          0        0     0          0     0
en1        1500  <Link#10>   02:00:00:00:00:02        0     0          0        0     0          0     0
bridge0    1500  <Link#15>   02:00:00:00:00:03        0     0          0        0     0          0     0
en0        1500  <Link#14>   02:00:00:00:00:04 62335715     0 57764738723 24685179     0 7689878101     0
en0        1500  10.0.0        10.0.0.2        62335715     - 57764738723 24685179     - 7689878101     -
en8*       1500  <Link#31>                            5     0        500        6     0        600     0
utun8      1280  <Link#26>                       147813     0   18585630   195381     0   16952511     0
@@disk
              disk0               disk4 
    KB/t xfrs   MB     KB/t xfrs   MB 
   17.07 154910222 2581812.54   254.80 1156 287.64 
@@cpu
      cpu    load average
 us sy id   1m   5m   15m
  4  2 94  2.25 1.85 1.81
  7  3 90  2.25 1.85 1.81`)

export const MAC_SLOW = wrap(`@@mount
/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)
devfs on /dev (devfs, local, nobrowse)
/dev/disk3s6 on /System/Volumes/VM (apfs, local, noexec, journaled, noatime, nobrowse)
/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)
map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)
/dev/disk4s1 on /Volumes/Some App 1.0 (hfs, local, nodev, nosuid, read-only, noowners, quarantine, mounted by someone)
/dev/disk7s1 on /Volumes/외장 디스크 (hfs, local, nodev, nosuid, journaled)
/dev/disk7s2 on /Volumes/two
lines (hfs, local, journaled)
/dev/disk3s7 on /Volumes/SameContainer (apfs, local, journaled)
/dev/disk9s1 on /Volumes/Other (apfs, local, journaled)
/dev/disk9s2 on /Volumes/OtherToo (apfs, local, journaled)
server:/export on /Volumes/nfs (nfs, nodev, nosuid)
@@df
Filesystem     1024-blocks      Used Available Capacity iused      ifree %iused  Mounted on
/dev/disk3s1s1   482797652  12348756 154423020     8%  458731 1544230200    0%   /
devfs                  213       213         0   100%     741          0  100%   /dev
/dev/disk3s6     482797652   1048596 154423020     1%       1 1544230200    0%   /System/Volumes/VM
/dev/disk3s5     482797652 306198880 154423020    67% 2995888 1544230200    0%   /System/Volumes/Data
/dev/disk4s1        271392    268192      3200    99%     119 4294967160    0%   /Volumes/Some App 1.0
/dev/disk7s1       1000000    250000    750000    25%     100        900   10%   /Volumes/외장 디스크
/dev/disk7s2       2000000   1000000   1000000    50%       0          0     -   /Volumes/two
lines
/dev/disk3s7     482797652        40 154423020     1%       1 1544230200    0%   /Volumes/SameContainer
/dev/disk9s1       5000000   1000000   4000000    20%      10        990    1%   /Volumes/Other
/dev/disk9s2       5000000        10   4000000     1%       1        990    1%   /Volumes/OtherToo`)
