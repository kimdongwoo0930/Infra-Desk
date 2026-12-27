// 선 글자(┌│├╭╮)와 블록 글자(█▄░)는 글꼴로는 줄 사이가 끊긴다. WebGL 그리기는 이 글자들을 칸에 맞춰 직접 그린다.
// 브라우저가 내주는 WebGL 개수는 적어서 보이는 탭만 쓰고, 못 쓰거나 잃으면 xterm의 기본(DOM) 그리기로 돌아간다
import { WebglAddon } from '@xterm/addon-webgl'
import type { Terminal } from '@xterm/xterm'
import { withStyleNonce } from './csp'

/** 버린 canvas의 WebGL은 메모리가 정리될 때까지 개수에 남는다. 바로 돌려줘야 탭을 자주 바꿔도 한도를 넘지 않는다 */
const release = (gl: WebGL2RenderingContext | null): void => gl?.getExtension('WEBGL_lose_context')?.loseContext()

let gpu: boolean | undefined

/** GPU 없이 흉내 내는 WebGL(--disable-gpu, 가상 머신)은 DOM보다 느려서 쓰지 않는다 */
function hasGpu(): boolean {
  if (gpu === undefined) {
    const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true })
    gpu = gl !== null
    release(gl)
  }
  return gpu
}

export function gpuDrawing(terminal: Terminal): { on(): void; off(): void } {
  let addon: WebglAddon | undefined
  /** 한 번 실패하거나 잃은 터미널은 다시 시도하지 않는다 */
  let gaveUp = false

  const off = (): void => {
    if (!addon) return
    const old = addon
    addon = undefined
    const canvases = [...(terminal.element?.querySelectorAll('canvas') ?? [])]
    // 버리면 xterm이 DOM 그리기를 새로 만든다. 그 <style>에도 nonce가 있어야 한다
    withStyleNonce(() => old.dispose())
    // 2d canvas는 null을 돌려준다
    for (const canvas of canvases) release(canvas.getContext('webgl2'))
  }

  return {
    off,
    on() {
      if (addon || gaveUp) return
      try {
        if (!hasGpu()) {
          gaveUp = true
          return
        }
        const next = new WebglAddon()
        next.onContextLoss(() => {
          gaveUp = true
          off()
        })
        addon = next
        terminal.loadAddon(next)
      } catch (error) {
        gaveUp = true
        console.warn('WebGL로 그리지 못해요', error)
        off()
      }
    }
  }
}
