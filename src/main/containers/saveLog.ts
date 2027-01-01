// 보이는 로그를 받는 폴더에 저장. 이름은 <컨테이너>-<날짜>-<시각>.log, 같은 이름이면 번호. 덮어쓰지 않는다
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Os } from '../../shared/config/os'
import { localName, numbered } from '../../shared/rules/localName'
import { codeOf, localError, openFolder } from '../localFiles/downloadFolder'

const two = (n: number): string => String(n).padStart(2, '0')

export async function saveLog(folder: string, container: string, text: string, os: Os, now = new Date()): Promise<string> {
  const real = await openFolder(folder)
  const date = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}`
  const name = localName(`${container}-${date}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}.log`, os)
  for (let n = 0; n < 1000; n++) {
    const path = join(real, numbered(name, n, false))
    try {
      // wx: 있으면(링크 포함) 쓰지 않는다
      await writeFile(path, text, { flag: 'wx', mode: 0o600 })
      return path
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw localError(error)
    }
  }
  throw localError(undefined)
}
