import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'
import { licenses } from './scripts/dist/licenses'
import { CSP_NONCE_PLACEHOLDER } from './src/shared/config/csp'
import { DEV_HOST, devServer } from './src/shared/config/devServer'

// 개발 서버는 React 새로 고침용 인라인 스크립트, 스타일 주입, HMR 웹소켓이 필요해서 그때만 푼다
function csp(devPort: number): Plugin {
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
        `connect-src 'self'${dev ? ` ws://${DEV_HOST}:${devPort}` : ''}`,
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

export default defineConfig(({ command, mode }) => {
  // `npm run dev:mock`만 예시 데이터를 쓴다. 빌드에는 언제나 진짜가 들어간다
  const mock = command === 'serve' && mode === 'mock'
  const { port, cacheDir } = devServer(mock, Boolean(process.env['INFRADESK_DATA_DIR']))
  // 화면에 붙는 디버깅 통로. 개발 실행과 CI의 켜 보기용 빌드(--mode smoke)만 연다. 만들 때 정해지고 켤 때는 못 바꾼다
  const debugBuild = command === 'serve' ? 'dev' : mode === 'smoke' ? 'smoke' : 'none'
  return {
    main: { plugins: [licenses()], define: { __DEBUG_BUILD__: JSON.stringify(debugBuild) } },
    preload: { plugins: [licenses()] },
    renderer: {
      resolve: {
        alias: { '@api-impl': resolve(`src/renderer/src/api/${mock ? 'mock' : 'real'}.ts`) }
      },
      cacheDir: resolve(cacheDir),
      // 포트가 차 있으면 다른 포트로 넘어가지 않고 멈춘다. main과 CSP가 이 주소만 믿는다
      server: { host: DEV_HOST, port, strictPort: true },
      plugins: [react(), tailwindcss(), csp(port), licenses()],
      build: {
        // 작은 글꼴 파일이 data: 주소로 바뀌면 CSP(font-src 'self')에 막힌다
        assetsInlineLimit: 0
      }
    }
  }
})
