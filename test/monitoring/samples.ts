// 서버가 답하는 글의 견본. 이름, 호스트 이름, 주소, 일련번호는 지어낸 것이다.
// MAC_*는 macOS 26.7의 진짜 출력에서 그런 것만 바꾼 것. UBUNTU·ROCKY·ALPINE은 test/sudo-distro/monitoring.test.ts가
// 배포판 컨테이너에서 받은 진짜 출력(meminfo는 줄을 덜었다). DEBIAN은 칸이 더 적은 옛 모양대로 만든 것

export const wrap = (lines: string): string => `@@infradesk:begin\n${lines}\n@@infradesk:end\n`

const prefix = (file: string, text: string): string => text.split('\n').map((line) => `/proc/${file}:${line}`).join('\n')

export interface Linux {
  stat: string
  meminfo: string
  dev: string
  diskstats: string
  snmp: string
  extra: string
  loadavg?: string
  uptime?: string
  bootId?: string
}

const fast = ({ stat, meminfo, dev, diskstats, snmp, extra, loadavg = '0.52 0.58 0.59 1/389 12345', uptime = '350735.47 1301413.02', bootId = '00000000-1111-2222-3333-444444444444' }: Linux): string =>
  wrap(
    [
      prefix('stat', stat),
      prefix('meminfo', meminfo),
      prefix('net/dev', dev),
      prefix('diskstats', diskstats),
      prefix('net/snmp', snmp),
      prefix('loadavg', loadavg),
      prefix('uptime', uptime),
      prefix('sys/kernel/random/boot_id', bootId),
      extra
    ].join('\n')
  )

const DEV_HEAD = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed`
export const iface = (name: string, rx: number, tx: number): string => `${name.padStart(6)}: ${rx} 100 0 0 0 0 0 0 ${tx} 90 0 0 0 0 0 0`
const SNMP = `Ip: Forwarding DefaultTTL InReceives
Ip: 1 64 1000
Tcp: RtoAlgorithm RtoMin RtoMax MaxConn ActiveOpens PassiveOpens AttemptFails EstabResets CurrEstab InSegs OutSegs RetransSegs InErrs OutRsts InCsumErrors
Tcp: 1 200 120000 -1 100 200 3 4 5 9000 8000 80 0 6 0
Udp: InDatagrams NoPorts
Udp: 5 0`

/** 우분투 24.04 컨테이너의 진짜 출력(boot id와 켜진 때는 바꿈) */
export const UBUNTU: Linux = {
  stat: `cpu  4524 1 3030 225148 825 0 145 0 0 0
cpu0 1259 0 773 56188 164 0 41 0 0 0
cpu1 998 0 705 56417 273 0 71 0 0 0
cpu2 1119 0 802 56155 251 0 22 0 0 0
cpu3 1146 1 749 56386 134 0 9 0 0 0
ctxt 1495033
btime 1795000000
processes 6328
procs_running 1
procs_blocked 0`,
  meminfo: `MemTotal:       16367500 kB
MemFree:        13085140 kB
MemAvailable:   15238804 kB
Buffers:          119052 kB
Cached:          2255896 kB
SwapCached:            0 kB
SwapTotal:       3145724 kB
SwapFree:        3145724 kB
Zswap:                 0 kB
Slab:             274460 kB
HugePages_Total:       0
Hugetlb:               0 kB`,
  dev: `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo:       0       0    0    0    0     0          0         0        0       0    0    0    0     0       0          0
  eth0: 83235845   11313    0    0    0     0          0         0   569769    8275    0    0    0     0       0          0`,
  diskstats: `   7       0 loop0 11 0 28 6 0 0 0 0 0 4 6 0 0 0 0 0 0
   7       1 loop1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       2 loop2 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       3 loop3 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       4 loop4 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       5 loop5 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       6 loop6 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       7 loop7 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   8       0 sda 13946 6150 1290294 9175 24177 96704 8651147 119236 0 9495 128633 4063 69 471592 221 0 0
   8       1 sda1 13241 6116 1254374 9042 24151 96675 8650784 119230 0 10718 128494 4060 68 467480 221 0 0
   8      14 sda14 182 0 1952 32 0 0 0 0 0 35 32 0 0 0 0 0 0
   8      15 sda15 163 0 16104 36 1 0 1 0 0 30 37 0 0 0 0 0 0
 259       0 sda16 193 34 13480 36 20 21 258 4 0 37 41 3 1 4112 0 0 0`,
  snmp: `Ip: Forwarding DefaultTTL InReceives InHdrErrors InAddrErrors ForwDatagrams InUnknownProtos InDiscards InDelivers OutRequests OutDiscards OutNoRoutes ReasmTimeout ReasmReqds ReasmOKs ReasmFails FragOKs FragFails FragCreates OutTransmits
Ip: 1 64 11298 0 0 0 0 0 11298 8270 0 0 0 0 0 0 0 0 0 8270
Icmp: InMsgs InErrors InCsumErrors InDestUnreachs InTimeExcds InParmProbs InSrcQuenchs InRedirects InEchos InEchoReps InTimestamps InTimestampReps InAddrMasks InAddrMaskReps OutMsgs OutErrors OutRateLimitGlobal OutRateLimitHost OutDestUnreachs OutTimeExcds OutParmProbs OutSrcQuenchs OutRedirects OutEchos OutEchoReps OutTimestamps OutTimestampReps OutAddrMasks OutAddrMaskReps
Icmp: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
Tcp: RtoAlgorithm RtoMin RtoMax MaxConn ActiveOpens PassiveOpens AttemptFails EstabResets CurrEstab InSegs OutSegs RetransSegs InErrs OutRsts InCsumErrors
Tcp: 1 200 120000 -1 3 2 0 0 1 11295 8268 0 0 0 0
Udp: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors InCsumErrors IgnoredMulti MemErrors
Udp: 3 0 0 3 0 0 0 0 0
UdpLite: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors InCsumErrors IgnoredMulti MemErrors
UdpLite: 0 0 0 0 0 0 0 0 0`,
  extra: `disk=sda`,
  loadavg: '0.71 0.30 0.15 2/310 3115',
  uptime: '586.85 2251.48',
  bootId: '00000000-1111-2222-3333-444444444444'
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

/** 알파인(busybox) 컨테이너의 진짜 출력(boot id와 켜진 때는 바꿈) */
export const ALPINE: Linux = {
  stat: `cpu  2605 0 1127 11034 1278 0 126 0 0 0
cpu0 776 0 290 2601 326 0 59 0 0 0
cpu1 566 0 269 2820 318 0 28 0 0 0
cpu2 678 0 293 2866 200 0 20 0 0 0
cpu3 584 0 274 2746 433 0 17 0 0 0
ctxt 1057950
btime 1795200000
processes 2543
procs_running 2
procs_blocked 0`,
  meminfo: `MemTotal:       16366484 kB
MemFree:        13402828 kB
MemAvailable:   15172508 kB
Buffers:           83108 kB
Cached:          1936388 kB
SwapCached:            0 kB
SwapTotal:       3145724 kB
SwapFree:        3145724 kB
Zswap:                 0 kB
Slab:             224036 kB
HugePages_Total:       0
Hugetlb:               0 kB`,
  dev: `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo:       0       0    0    0    0     0          0         0        0       0    0    0    0     0       0          0
  eth0: 15605829    1361    0    0    0     0          0         0    49847     593    0    0    0     0       0          0`,
  diskstats: `   7       0 loop0 11 0 28 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       1 loop1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       2 loop2 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       3 loop3 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       4 loop4 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       5 loop5 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       6 loop6 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       7 loop7 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
 259       0 nvme0n1 14209 6121 1263998 4572 19737 56360 5227131 423414 0 13605 429268 2168 0 185416 1276 19 4
 259       1 nvme0n1p1 13458 6085 1227078 4409 19699 56331 5226768 423393 0 15020 429079 2165 0 181304 1276 0 0
 259       2 nvme0n1p14 182 0 1952 35 0 0 0 0 0 37 35 0 0 0 0 0 0
 259       3 nvme0n1p15 207 0 17144 48 1 0 1 0 0 39 49 0 0 0 0 0 0
 259       4 nvme0n1p16 195 36 13440 42 25 21 258 16 0 47 59 3 0 4112 0 0 0`,
  snmp: `Ip: Forwarding DefaultTTL InReceives InHdrErrors InAddrErrors ForwDatagrams InUnknownProtos InDiscards InDelivers OutRequests OutDiscards OutNoRoutes ReasmTimeout ReasmReqds ReasmOKs ReasmFails FragOKs FragFails FragCreates OutTransmits
Ip: 1 64 1353 0 0 0 0 0 1353 592 0 0 0 0 0 0 0 0 0 592
Icmp: InMsgs InErrors InCsumErrors InDestUnreachs InTimeExcds InParmProbs InSrcQuenchs InRedirects InEchos InEchoReps InTimestamps InTimestampReps InAddrMasks InAddrMaskReps OutMsgs OutErrors OutRateLimitGlobal OutRateLimitHost OutDestUnreachs OutTimeExcds OutParmProbs OutSrcQuenchs OutRedirects OutEchos OutEchoReps OutTimestamps OutTimestampReps OutAddrMasks OutAddrMaskReps
Icmp: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
Tcp: RtoAlgorithm RtoMin RtoMax MaxConn ActiveOpens PassiveOpens AttemptFails EstabResets CurrEstab InSegs OutSegs RetransSegs InErrs OutRsts InCsumErrors
Tcp: 1 200 120000 -1 1 2 0 0 1 1351 592 0 0 3 0
Udp: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors InCsumErrors IgnoredMulti MemErrors
Udp: 2 0 0 2 0 0 0 0 0
UdpLite: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors InCsumErrors IgnoredMulti MemErrors
UdpLite: 0 0 0 0 0 0 0 0 0`,
  extra: `disk=nvme0n1`,
  loadavg: '0.94 0.24 0.08 2/297 99',
  uptime: '41.87 110.35',
  bootId: '00000000-9999-aaaa-bbbb-cccccccccccc'
}

/** 록키 9 컨테이너의 진짜 출력(boot id와 켜진 때는 바꿈) */
export const ROCKY: Linux = {
  stat: `cpu  3900 1 1552 39628 2314 0 85 0 0 0
cpu0 847 0 406 10106 493 0 27 0 0 0
cpu1 837 0 350 10121 540 0 12 0 0 0
cpu2 1277 0 414 9663 494 0 31 0 0 0
cpu3 938 1 381 9736 785 0 13 0 0 0
ctxt 1418648
btime 1795100000
processes 3055
procs_running 1
procs_blocked 1`,
  meminfo: `MemTotal:       16366484 kB
MemFree:        12854780 kB
MemAvailable:   15262064 kB
Buffers:          102088 kB
Cached:          2526308 kB
SwapCached:            0 kB
SwapTotal:       3145724 kB
SwapFree:        3145724 kB
Zswap:                 0 kB
Slab:             275076 kB
HugePages_Total:       0
Hugetlb:               0 kB`,
  dev: `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo:       0       0    0    0    0     0          0         0        0       0    0    0    0     0       0          0
  eth0: 170854579   26255    0    0    0     0          0         0  1096907   15862    0    0    0     0       0          0`,
  diskstats: `   7       0 loop0 11 0 28 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       1 loop1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       2 loop2 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       3 loop3 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       4 loop4 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       5 loop5 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       6 loop6 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
   7       7 loop7 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
 259       0 nvme0n1 14334 6724 1262315 3987 31388 80571 8435883 996179 0 24943 1002083 14694 1 179862988 1912 19 3
 259       1 nvme0n1p1 13598 6080 1228862 3865 31350 80542 8435520 996135 16 26815 1001909 14662 0 178039752 1908 0 0
 259       2 nvme0n1p14 182 0 1952 22 0 0 0 0 0 23 22 0 0 0 0 0 0
 259       3 nvme0n1p15 224 610 15726 50 1 0 1 0 0 24 51 1 1 201164 0 0 0
 259       4 nvme0n1p16 163 34 11391 26 25 21 258 42 0 63 72 31 0 1622072 3 0 0`,
  snmp: `Ip: Forwarding DefaultTTL InReceives InHdrErrors InAddrErrors ForwDatagrams InUnknownProtos InDiscards InDelivers OutRequests OutDiscards OutNoRoutes ReasmTimeout ReasmReqds ReasmOKs ReasmFails FragOKs FragFails FragCreates OutTransmits
Ip: 1 64 26240 0 0 0 0 0 26240 15857 0 0 0 0 0 0 0 0 0 15857
Icmp: InMsgs InErrors InCsumErrors InDestUnreachs InTimeExcds InParmProbs InSrcQuenchs InRedirects InEchos InEchoReps InTimestamps InTimestampReps InAddrMasks InAddrMaskReps OutMsgs OutErrors OutRateLimitGlobal OutRateLimitHost OutDestUnreachs OutTimeExcds OutParmProbs OutSrcQuenchs OutRedirects OutEchos OutEchoReps OutTimestamps OutTimestampReps OutAddrMasks OutAddrMaskReps
Icmp: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0
Tcp: RtoAlgorithm RtoMin RtoMax MaxConn ActiveOpens PassiveOpens AttemptFails EstabResets CurrEstab InSegs OutSegs RetransSegs InErrs OutRsts InCsumErrors
Tcp: 1 200 120000 -1 22 2 0 0 1 26196 15813 0 0 25 0
Udp: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors InCsumErrors IgnoredMulti MemErrors
Udp: 44 0 0 44 0 0 0 0 0
UdpLite: InDatagrams NoPorts InErrors OutDatagrams RcvbufErrors SndbufErrors InCsumErrors IgnoredMulti MemErrors
UdpLite: 0 0 0 0 0 0 0 0 0`,
  extra: `disk=nvme0n1`,
  loadavg: '0.82 0.28 0.10 2/298 596',
  uptime: '120.22 396.28',
  bootId: '00000000-5555-6666-7777-888888888888'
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
