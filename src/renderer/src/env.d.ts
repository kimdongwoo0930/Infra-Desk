import type { PreloadBridge } from '../../shared/bridge/bridge'
import type { DevBridge } from '../../shared/config/dev'

declare global {
  interface Window {
    api: PreloadBridge
    dev?: DevBridge // 개발 실행에서만 있음
  }
}
