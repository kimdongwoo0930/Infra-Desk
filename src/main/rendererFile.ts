// 빌드한 화면(index.html)을 열 때마다 CSP nonce를 새로 만들어 넣는다.
// 주소는 file:// 그대로라서 저장된 값(localStorage)이 유지된다
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { net, protocol } from 'electron'
import { CSP_NONCE_PLACEHOLDER } from '../shared/csp'

export function serveIndexWithNonce(indexPath: string): void {
  const indexPathname = pathToFileURL(indexPath).pathname
  protocol.handle('file', async (request) => {
    // 다른 파일은 원래대로 읽는다
    if (new URL(request.url).pathname !== indexPathname) {
      return net.fetch(request.url, { bypassCustomProtocolHandlers: true })
    }
    const html = await readFile(indexPath, 'utf8')
    const nonce = randomBytes(16).toString('base64')
    return new Response(html.replaceAll(CSP_NONCE_PLACEHOLDER, nonce), {
      headers: { 'content-type': 'text/html; charset=utf-8' }
    })
  })
}
