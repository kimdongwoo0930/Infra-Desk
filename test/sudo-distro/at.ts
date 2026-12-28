// 배포판 시험이 같이 쓰는 것. 서버는 러너에 띄운 컨테이너거나 맥 러너 자신이다
import { execFileSync } from 'node:child_process'
import type { TestContext } from 'node:test'
import { filesAt, type FilesOptions } from '../helpers/files'

export const { CI, SERVER_PORT, SERVER_KEY, SERVER_HOSTKEY, SUDO_PASSWORD = '', CONTAINER, EXPECT_SUDO_RS } = process.env
export const skip = CI !== 'true' || !SERVER_PORT
export const linux = Boolean(CONTAINER)

/** 서버에서 root로 (시험을 차리고 본 것을 확인하는 길) */
export function root(script: string, input?: Buffer): string {
  const [program, args] = linux ? ['docker', ['exec', '-i', CONTAINER!, 'sh', '-c', script]] : ['sudo', ['sh', '-c', script]]
  return execFileSync(program as string, args as string[], { input, maxBuffer: 16 * 1024 * 1024 }).toString()
}
export const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`
export const put = (path: string, content: string | Buffer): void => void root(`cat > ${quote(path)}`, Buffer.from(content))

export async function account(t: TestContext, user: string, options: FilesOptions = {}) {
  const knownHosts = `[127.0.0.1]:${SERVER_PORT} ${SERVER_HOSTKEY}\n`
  const made = await filesAt(t, Number(SERVER_PORT), { knownHosts, sudo: 'sudo', ...options }, { kind: 'key-path', path: SERVER_KEY! }, user)
  return { ...made, id: made.saved.id }
}
