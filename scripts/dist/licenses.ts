// 앱에 담기는 라이브러리와 글꼴의 라이선스 글을 out/licenses.txt 하나로 모은다.
// 화면에 묶이는 것은 빌드가 읽은 파일에서, main이 실행 때 읽는 것은 package.json의 dependencies에서 찾는다
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Plugin } from 'vite'

/** 모듈로는 보이지 않지만 결과물에 들어가는 것: Tailwind의 기본 CSS, Electron 자체 */
// dompurify는 Monaco가 제 안에 베껴 담고 있다
const ALWAYS = ['tailwindcss', 'electron', 'dompurify']
/** electron-builder.yml에서 빼는 네이티브 빌드용 */
const NOT_SHIPPED = ['cpu-features', 'nan', 'buildcheck']

const root = resolve('.')
const found = new Set<string>()

const packageDir = (name: string): string => join(root, 'node_modules', name)
const manifest = (dir: string): { name: string; version: string; license?: string; dependencies?: Record<string, string> } =>
  JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))

/** 모듈의 경로가 속한 패키지 폴더 */
function packageOf(id: string): string | undefined {
  const parts = id.split('?')[0]!.replaceAll('\\', '/').split('/node_modules/')
  if (parts.length < 2) return undefined
  const [first, second] = parts.at(-1)!.split('/')
  const name = first!.startsWith('@') ? `${first}/${second}` : first!
  return join(...[parts.slice(0, -1).join('/node_modules/'), 'node_modules', name])
}

function runtime(dependencies: Record<string, string> = {}): void {
  for (const name of Object.keys(dependencies)) {
    const dir = packageDir(name)
    if (NOT_SHIPPED.includes(name) || found.has(dir)) continue
    found.add(dir)
    runtime(manifest(dir).dependencies)
  }
}

function section(dir: string): string {
  const { name, version, license } = manifest(dir)
  const files = readdirSync(dir).filter((file) => /^(licen[cs]e|copying|notice|thirdpartynotices|ofl)/i.test(file)).sort()
  if (files.length === 0 && !license) throw new Error(`라이선스를 알 수 없어요: ${name}`)
  const texts = files.map((file) => readFileSync(join(dir, file), 'utf8').trim())
  return [`${'='.repeat(72)}\n${name} ${version}${license ? ` (${license})` : ''}\n${'='.repeat(72)}`, ...texts].join('\n\n')
}

export function licenses(): Plugin {
  return {
    name: 'infradesk-licenses',
    apply: 'build',
    buildEnd() {
      for (const id of this.getModuleIds()) {
        const dir = packageOf(id)
        if (dir && existsSync(join(dir, 'package.json'))) found.add(dir)
      }
    },
    // main, preload, 화면 순서로 빌드한다. 모은 것이 늘 때마다 다시 적는다
    closeBundle() {
      for (const name of ALWAYS) found.add(packageDir(name))
      runtime(manifest(root).dependencies)
      const sections = new Map([...found].map((dir) => [`${manifest(dir).name}@${manifest(dir).version}`, dir]))
      const text = [...sections.keys()].sort().map((key) => section(sections.get(key)!))
      mkdirSync(join(root, 'out'), { recursive: true })
      writeFileSync(join(root, 'out', 'licenses.txt'), `${text.join('\n\n')}\n`)
    }
  }
}
