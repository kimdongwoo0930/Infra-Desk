import '@fontsource/ibm-plex-sans-kr/400.css'
import '@fontsource/ibm-plex-sans-kr/500.css'
import '@fontsource/ibm-plex-sans-kr/600.css'
import '@fontsource/ibm-plex-sans-kr/700.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/500.css'
import './styles/index.css'

import { setNonce } from 'get-nonce'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'

// 빌드한 화면의 CSP는 nonce가 있는 <style>만 받는다. 개발 실행에는 nonce가 없다
const nonce = document.querySelector<HTMLMetaElement>('meta[name="csp-nonce"]')?.content
if (nonce) setNonce(nonce)

// 창 버튼 자리와 스크롤 막대는 맥과 그 밖으로만 나눈다 (styles/index.css)
document.documentElement.dataset.os = window.api.os === 'mac' ? 'mac' : 'other'
// 전체 화면에서는 OS가 창 버튼을 치운다. 개발 때 맥에서 Windows를 흉내 내는 창은 overlay가 없어 그대로다
const overlay = (navigator as { windowControlsOverlay?: EventTarget }).windowControlsOverlay
overlay?.addEventListener('geometrychange', (event) => {
  document.documentElement.toggleAttribute('data-no-window-controls', !(event as Event & { visible: boolean }).visible)
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
