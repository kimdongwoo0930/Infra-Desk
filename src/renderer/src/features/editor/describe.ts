// 편집기 둘레에 적는 글: 언어, 크기, 소유와 권한, 탭 이름
import type { LineEnding, OpenedFile } from '../../../../shared/models'

export const LANGUAGES = {
  yaml: 'YAML',
  json: 'JSON',
  shell: 'Shell',
  dockerfile: 'Dockerfile',
  ini: 'INI',
  nginx: 'Nginx',
  python: 'Python',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  html: 'HTML',
  css: 'CSS',
  xml: 'XML',
  sql: 'SQL',
  markdown: 'Markdown',
  go: 'Go',
  java: 'Java',
  rust: 'Rust',
  plaintext: '텍스트'
} as const

export type Language = keyof typeof LANGUAGES

const BY_EXTENSION: Record<string, Language> = {
  yml: 'yaml', yaml: 'yaml', json: 'json', sh: 'shell', bash: 'shell', zsh: 'shell',
  dockerfile: 'dockerfile', ini: 'ini', conf: 'ini', cfg: 'ini', cnf: 'ini', toml: 'ini', env: 'ini',
  properties: 'ini', service: 'ini', timer: 'ini', socket: 'ini',
  py: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript', html: 'html', htm: 'html', css: 'css',
  xml: 'xml', plist: 'xml', svg: 'xml', sql: 'sql', md: 'markdown', go: 'go', java: 'java', rs: 'rust'
}

/** 파일 이름으로, 모르면 첫 줄(#!)로 */
export function languageOf(path: string, firstLine = ''): Language {
  // app.yml.bak은 app.yml로 본다
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase().replace(/(?<=.)(\.(bak|old|orig))+$/, '')
  if (name === 'dockerfile' || name.startsWith('dockerfile.') || name === 'containerfile') return 'dockerfile'
  if (name === '.env' || name.startsWith('.env.')) return 'ini'
  if (/^\.(bashrc|bash_profile|bash_logout|bash_aliases|profile|zshrc|zprofile|zshenv)$/.test(name)) return 'shell'
  const dot = name.lastIndexOf('.')
  const extension = dot >= 0 ? name.slice(dot + 1) : ''
  // nginx 폴더의 규칙은 확장자를 모르거나(example.com) .conf인 것에만. index.html은 HTML이다
  if (name === 'nginx.conf' || (/\/(nginx|sites-available|sites-enabled)\//.test(path) && (extension === 'conf' || !BY_EXTENSION[extension]))) return 'nginx'
  const known = BY_EXTENSION[extension]
  if (known) return known
  if (/^#!.*\b(ba|da|z)?sh\b/.test(firstLine)) return 'shell'
  if (/^#!.*\bpython/.test(firstLine)) return 'python'
  return 'plaintext'
}

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1023.95 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value.toFixed(1)} ${units[unit]}`
}

export const eolText = (eol: LineEnding): string => ({ lf: 'LF', crlf: 'CRLF', mixed: 'LF·CRLF 섞임' })[eol]

/** SFTP는 소유자를 숫자로만 준다. root만 이름을 안다 */
export function ownerText({ uid, mode }: Pick<OpenedFile, 'uid' | 'mode'>): string | undefined {
  if (!mode) return undefined
  const rights = (mode & 0o7777).toString(8).padStart(3, '0')
  return uid === 0 ? `root 소유 · ${rights}` : rights
}

/** 탭 이름. 같은 이름이 둘이면 갈라지는 데까지 폴더를 붙인다 */
export function tabNames(paths: readonly string[]): Map<string, string> {
  const parts = paths.map((path) => path.split('/').filter(Boolean))
  return new Map(
    paths.map((path, i) => {
      const own = parts[i]!
      const name = own.at(-1) ?? path
      const same = parts.filter((other, j) => j !== i && other.at(-1) === name)
      if (!same.length) return [path, name]
      let depth = 2
      const tail = (list: string[]): string => list.slice(-depth, -1).join('/')
      while (depth < own.length && same.some((other) => tail(other) === tail(own))) depth++
      const folder = tail(own)
      return [path, `${name} · ${folder || '/'}`]
    })
  )
}
