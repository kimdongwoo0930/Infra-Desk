// 열린 포트의 글을 돌려 볼 가짜 /proc와 passwd
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tempDir } from './temp'

/** [포트, 상태, uid, inode] */
export type FakeSocket = readonly [number, string, number, number]

export function fakeProc({ tcp = [], tcp6 = [], self = 1000 }: { tcp?: readonly FakeSocket[]; tcp6?: readonly FakeSocket[]; self?: number }) {
  const dir = tempDir()
  for (const at of ['net', 'self', 'sys/kernel/random']) mkdirSync(join(dir, at), { recursive: true })
  const table = (name: string, sockets: readonly FakeSocket[], address: string): void =>
    writeFileSync(
      join(dir, 'net', name),
      ['  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode', ...sockets.map(([port, state, uid, inode], i) => `${String(i).padStart(4)}: ${address}:${port.toString(16).toUpperCase().padStart(4, '0')} ${address}:0000 ${state} 00000000:00000000 00:00000000 00000000 ${String(uid).padStart(5)}        0 ${inode} 1 0000000000000000 100 0 0 10 0`)].join('\n') + '\n'
    )
  table('tcp', tcp, '00000000')
  table('tcp6', tcp6, '0'.repeat(32))
  writeFileSync(join(dir, 'self', 'status'), `Name:\tsh\nUid:\t${self}\t${self}\t${self}\t${self}\n`)
  writeFileSync(join(dir, 'sys/kernel/random/boot_id'), 'boot-1\n')
  const passwd = join(dir, 'passwd')
  writeFileSync(passwd, 'root:x:0:0:root:/root:/bin/sh\nwww-data:x:33:33::/var/www:/bin/false\nnobody:x:65534:65534::/:/bin/false\n')
  return {
    dir,
    passwd,
    process(pid: number, comm: string, files: string[], cgroup?: string): void {
      mkdirSync(join(dir, String(pid), 'fd'), { recursive: true })
      writeFileSync(join(dir, String(pid), 'comm'), `${comm}\n`)
      if (cgroup) writeFileSync(join(dir, String(pid), 'cgroup'), `${cgroup}\n`)
      files.forEach((target, fd) => symlinkSync(target, join(dir, String(pid), 'fd', String(fd))))
    }
  }
}
