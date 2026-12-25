// Electron fuse. 아홉 개를 모두 정한다. Electron이 새 fuse를 만들면 빌드가 멈춘다
import { FuseV1Options, FuseVersion } from '@electron/fuses'

export const FUSES = {
  // ELECTRON_RUN_AS_NODE, NODE_OPTIONS, --inspect로 앱을 다른 일에 쓰지 못하게
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  // 코드는 asar에서만 읽고, 바뀌었는지 확인한다
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  // 화면은 app://로만 연다. file://에 더 주는 권한은 필요 없다
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
  // 아래는 Electron의 기본값 그대로
  [FuseV1Options.EnableCookieEncryption]: false,
  [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
  [FuseV1Options.WasmTrapHandlers]: true
}

export const FUSE_CONFIG = { version: FuseVersion.V1, strictlyRequireAllFuses: true, ...FUSES }
export const fuseName = (index) => FuseV1Options[index]
