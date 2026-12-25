// 설치 파일의 SHA256을 적은 파일. 두 OS에서 같은 모양: node scripts/dist/sha256.mjs <dist> <mac|windows>
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [dist, name] = process.argv.slice(2)
const lines = readdirSync(dist)
  .filter((file) => /\.(dmg|exe)$/.test(file))
  .map((file) => `${createHash('sha256').update(readFileSync(join(dist, file))).digest('hex')}  ${file}\n`)
if (lines.length === 0) throw new Error(`설치 파일이 없어요: ${dist}`)
writeFileSync(join(dist, `SHA256-${name}.txt`), lines.join(''))
process.stdout.write(lines.join(''))
