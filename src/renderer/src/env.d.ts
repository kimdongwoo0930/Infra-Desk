import type { PreloadBridge } from '../../shared/bridge'

declare global {
  interface Window {
    api: PreloadBridge
  }
}
