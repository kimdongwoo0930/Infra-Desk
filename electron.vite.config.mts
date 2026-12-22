import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'

// 개발 서버는 React 새로 고침용 인라인 스크립트, 스타일 주입, HMR 웹소켓이 필요해서 그때만 푼다
function csp(): Plugin {
  return {
    name: 'infradesk-csp',
    transformIndexHtml(_html, ctx) {
      const dev = ctx.server !== undefined
      const inline = dev ? " 'unsafe-inline'" : ''
      const content = [
        "default-src 'none'",
        `script-src 'self'${inline}`,
        `style-src 'self'${inline}`,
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
        }
      ]
    }
  }
}

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [react(), tailwindcss(), csp()],
    build: {
      // 작은 글꼴 파일이 data: 주소로 바뀌면 CSP(font-src 'self')에 막힌다
      assetsInlineLimit: 0
    }
  }
})
