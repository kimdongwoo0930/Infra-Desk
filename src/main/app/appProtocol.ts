// 빌드한 화면을 app://로 연다. file://과 달리 화면이 자기 폴더 밖의 파일을 읽지 못한다.
// index.html을 열 때마다 CSP nonce를 새로 만들어 넣는다
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { protocol } from 'electron'
import { CSP_NONCE_PLACEHOLDER } from '../../shared/config/csp'
import { APP_SCHEME, assetPath } from './appPath'
import { cspNonceBytes } from '../config/app'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm'
}

/** 앱이 준비되기 전에 불러야 한다 */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true } }])
}

export function serveApp(root: string): void {
  const index = join(root, 'index.html')
  protocol.handle(APP_SCHEME, async (request) => {
    const path = assetPath(root, request.url)
    if (!path) return new Response(null, { status: 403 })
    try {
      const headers = { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }
      if (path !== index) return new Response(new Uint8Array(await readFile(path)), { headers })
      const html = await readFile(path, 'utf8')
      const nonce = randomBytes(cspNonceBytes).toString('base64')
      return new Response(html.replaceAll(CSP_NONCE_PLACEHOLDER, nonce), { headers })
    } catch {
      return new Response(null, { status: 404 })
    }
  })
}
