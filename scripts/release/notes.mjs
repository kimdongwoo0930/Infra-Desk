// 릴리스 본문: CHANGELOG.md의 그 버전 칸을 낸다. 태그와 package.json의 버전이 다르거나
// 칸의 이름이 아직 "다음 버전"이면 멈춘다
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export function releaseNotes(tag, version, changelog) {
  if (tag !== `v${version}`) throw new Error(`태그(${tag})와 package.json의 버전(${version})이 달라요`)
  const sections = changelog.split(/^## /m).slice(1)
  const found = sections.find((section) => section.split('\n')[0].trim().split(/\s/)[0] === version)
  if (!found) throw new Error(`CHANGELOG.md에 "## ${version}" 칸이 없어요. "다음 버전" 칸의 이름을 바꿔 주세요`)
  const body = found.slice(found.indexOf('\n') + 1).trim()
  if (!body) throw new Error(`CHANGELOG.md의 ${version} 칸이 비어 있어요`)
  return body
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
  const { version } = JSON.parse(read('package.json'))
  process.stdout.write(`${releaseNotes(process.argv[2], version, read('CHANGELOG.md').replaceAll('\r\n', '\n'))}\n`)
}
