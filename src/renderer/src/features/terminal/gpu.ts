// 선 글자(┌│├╭╮)와 블록 글자(█▄░)는 글꼴로는 줄 사이가 끊긴다. WebGL 그리기는 이 글자들을 칸에 맞춰 직접 그린다.
// 브라우저가 내주는 WebGL 개수는 적어서 보이는 탭만 쓰고, 못 쓰거나 잃으면 xterm의 기본(DOM) 그리기로 돌아간다
import { WebglAddon } from '@xterm/addon-webgl'
import type { Terminal } from '@xterm/xterm'
import { gpuAtlasAgainMs, gpuAtlasMaxPx } from '../../config/terminal'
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

interface GpuRenderer {
  _updateDimensions(): void
  dimensions: { css: { canvas: { height: number }; cell: { height: number } } }
}

/**
 * addon 0.19.0은 줄 높이(19.5px)에 줄 수를 곱한 값과 canvas 높이(반올림)가 달라진다. 그러면 새 줄마다 스크롤 막대가
 * 움직인 줄 알아 타이머를 다시 걸고, 쏟아지는 출력이 몇 배 느려진다. DOM 그리기처럼 canvas 높이를 줄 수로 나눈다.
 * addon을 붙인 뒤에 부른다
 */
function patchRowHeight(addon: WebglAddon, terminal: Terminal): void {
  const renderer = (addon as unknown as { _renderer?: GpuRenderer })._renderer
  if (!renderer?._updateDimensions) throw new Error('xterm.js의 WebGL 그리기가 0.19.0과 달라요')
  const update = renderer._updateDimensions.bind(renderer)
  renderer._updateDimensions = () => {
    update()
    renderer.dimensions.css.cell.height = renderer.dimensions.css.canvas.height / terminal.rows
  }
  renderer._updateDimensions()
}

export function gpuDrawing(terminal: Terminal): { on(): void; off(): void } {
  let addon: WebglAddon | undefined
  /** 한 번 실패하거나 잃은 터미널은 다시 시도하지 않는다 */
  let gaveUp = false
  let lastFull = -Infinity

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

  /** 그림판이 커지면 버리고 새로. 곧바로 또 커지는 글이면 그만 쓴다 */
  function refresh(full: WebglAddon): void {
    // 그 사이에 가려졌거나 이미 버렸다
    if (addon !== full) return
    const now = performance.now()
    gaveUp = now - lastFull < gpuAtlasAgainMs
    lastFull = now
    off()
    on()
  }

  function on(): void {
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
      let full = false
      next.onAddTextureAtlasCanvas((canvas) => {
        if (full || canvas.width < gpuAtlasMaxPx) return
        full = true
        // 지금은 그리는 중이다
        setTimeout(() => refresh(next))
      })
      addon = next
      terminal.loadAddon(next)
      patchRowHeight(next, terminal)
    } catch (error) {
      gaveUp = true
      console.warn('WebGL로 그리지 못해요', error)
      off()
    }
  }

  return { off, on }
}
