import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import { CSP_NONCE_PLACEHOLDER } from './src/shared/csp'

// 개발 서버는 React 새로 고침용 인라인 스크립트, 스타일 주입, HMR 웹소켓이 필요해서 그때만 푼다
function csp(): Plugin {
  return {
    name: 'infradesk-csp',
    transformIndexHtml(_html, ctx) {
      const dev = ctx.server !== undefined
      const inline = dev ? " 'unsafe-inline'" : ''
      // 배포 빌드에서는 main이 화면을 열 때마다 nonce를 새로 채운다 (Radix가 넣는 <style>용)
      const nonce = dev ? '' : ` 'nonce-${CSP_NONCE_PLACEHOLDER}'`
      const content = [
        "default-src 'none'",
        `script-src 'self'${inline}`,
        `style-src 'self'${inline}${nonce}`,
        "font-src 'self'",
        "img-src 'self' data:",
        `connect-src 'self'${dev ? ' ws://localhost:*' : ''}`,
        "base-uri 'none'",
        "form-action 'none'"
      ].join('; ')
      return [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content },
          injectTo: 'head-prepend'
        },
        // 첫 그림 전에 테마를 입히는 스크립트. index.html에 바로 적으면 빌드가 묶지 못한다고 알린다
        { tag: 'script', attrs: { src: './theme.js' }, injectTo: 'head' as const },
        ...(dev
          ? []
          : [{ tag: 'meta', attrs: { name: 'csp-nonce', content: CSP_NONCE_PLACEHOLDER }, injectTo: 'head' as const }])
      ]
    }
  }
}

export default defineConfig(({ command, mode }) => ({
  main: {},
  preload: {},
  renderer: {
    resolve: {
      // `npm run dev:mock`만 예시 데이터를 쓴다. 빌드에는 언제나 진짜가 들어간다
      alias: {
        '@api-impl': resolve(`src/renderer/src/api/${command === 'serve' && mode === 'mock' ? 'mock' : 'real'}.ts`)
      }
    },
    // 데이터 폴더를 따로 써서 켤 때는 Vite 캐시도 따로 둔다. 평소 켜 둔 개발 서버의 캐시를 다시 만들지 않게
    // 포트도 따로 둔다. 평소의 주소(5173)를 차지하면 그 주소에 저장된 옛 설정을 못 옮긴다
    ...(process.env['INFRADESK_DATA_DIR']
      ? { cacheDir: resolve('node_modules/.vite-session'), server: { port: 5273 } }
      : {}),
    plugins: [react(), tailwindcss(), csp()],
    build: {
      // 작은 글꼴 파일이 data: 주소로 바뀌면 CSP(font-src 'self')에 막힌다
      assetsInlineLimit: 0
    }
  }
}))
