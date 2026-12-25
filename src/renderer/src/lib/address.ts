// 화면에 적는 주소. SSH 기본 포트는 적지 않는다
import { sshDefaultPort } from '../../../shared/config/limits'

/** 주소와 뒤에 붙는 포트. 좁은 칸에서 주소만 줄이고 포트는 남길 때 나눠 쓴다. IPv6에 포트를 붙일 때는 대괄호 */
export function addressParts(host: string, port: number): [host: string, port: string] {
  if (port === sshDefaultPort || !Number.isFinite(port)) return [host, '']
  return [host.includes(':') ? `[${host}]` : host, `:${port}`]
}

export const formatAddress = (host: string, port: number): string => addressParts(host, port).join('')
