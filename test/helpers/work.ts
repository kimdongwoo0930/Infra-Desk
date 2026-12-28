// 파일 작업 시험이 같이 쓰는 차림. 임시 폴더(상자) 밖에 쓰지 못하는 sshd다(boxed-sshd.ts)
import { mkdirSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { boxedSshd } from './boxed-sshd'
import { filesAt, ok, type FilesOptions } from './files'

export async function practice(t: TestContext, options: Parameters<typeof boxedSshd>[1] = {}, files: FilesOptions = {}) {
  const server = await boxedSshd(t, options)
  const knownHosts = `[127.0.0.1]:${server.port} ${server.host.line}\n`
  const made = await filesAt(t, server.port, { knownHosts, ...files }, { kind: 'key-path', path: server.key.path }, userInfo().username)
  const id = made.saved.id
  const dir = join(server.box, 'work')
  mkdirSync(dir)
  const at = (...names: string[]): string => join(dir, ...names)
  const write = (name: string, content = name): string => (writeFileSync(at(name), content), at(name))
  const remove = async (...paths: string[]) => {
    const look = ok(await made.files.work.removeLook(id, paths))
    return made.files.work.remove(id, look.ticket)
  }
  return { ...made, id, box: server.box, dir, at, write, remove, work: made.files.work }
}
