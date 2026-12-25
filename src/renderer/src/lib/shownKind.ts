import type { ServerStatus } from '../../../shared/models/status'

/** 화면에 보일 상태. 이 컴퓨터의 네트워크가 끊긴 동안에는 쥐고 있는 연결이 살아 있는지 알 수 없다 */
export const shownKind = (kind: ServerStatus['kind'], online: boolean): ServerStatus['kind'] =>
  !online && kind === 'connected' ? 'checking' : kind
