import type { RunSpec } from '../../shared/models/containers'
// 이미지를 받거나 만들다 안 된 까닭 중 아는 것만 우리 말로. 나머지는 출력 그대로 보인다. 순수한 함수
const TROUBLES: readonly [RegExp, string][] = [
  [/keychain.*(user interaction is not allowed|-25308)|user interaction is not allowed/i, '맥의 키체인을 ssh에서 열 수 없어요. 서버에서 직접 로그인 정보를 풀어 주세요'],
  [/no space left on device/i, '서버의 저장 공간이 모자라요'],
  [/unauthorized|authentication required|no basic auth credentials|requested access to the resource is denied|pull access denied|denied: |manifest unknown|repository does not exist|not found: manifest|manifest for .* not found|failed to resolve reference.*not found/i, '받을 수 없는 이미지예요. 로그인이 필요하거나 저장소에 없는 이름이에요'],
  [/dial tcp|no such host|i\/o timeout|tls handshake timeout|connection refused|network is unreachable|temporary failure in name resolution|context deadline exceeded|client\.timeout exceeded/i, '서버에서 저장소에 닿지 못했어요. 네트워크를 확인해 주세요']
]

/** [띄우기]가 안 된 docker의 말에서 어느 칸인지. field가 없으면 칸이 아닌 것 */
export function runTrouble(said: string, { ports, mounts }: Pick<RunSpec, 'ports' | 'mounts'>): { field?: string; imageMissing?: true; words: string } | undefined {
  const path = /bind source path does not exist: ([^\n]*)/.exec(said)?.[1]?.trim()
  if (path !== undefined) {
    const exact = mounts.findIndex((one) => one.source === path)
    const at = exact >= 0 ? exact : mounts.findIndex((one) => one.source.startsWith('/'))
    return { ...(at >= 0 && { field: `mount.${at}` }), words: '서버에 없는 폴더예요' }
  }
  if (/container name [^\n]*is already in use/i.test(said)) return { field: 'name', words: '같은 이름의 컨테이너가 있어요' }
  if (/network \S+ not found/i.test(said)) return { field: 'network', words: '서버에 없는 네트워크예요' }
  if (/No such image|Unable to find image/i.test(said)) return { imageMissing: true, words: '이미지가 서버에 없어요' }
  if (/already allocated|already in use/i.test(said)) {
    const port = /(?:Bind for|listen (?:tcp|udp)[46]?|host port(?: for)?) (?:\[[^\]]*\]|[0-9.]*):(\d{1,5})/i.exec(said)?.[1]
    const at = port === undefined ? -1 : ports.findIndex((one) => Number(one.host) === Number(port))
    if (port !== undefined) return { ...(at >= 0 && { field: `port.${at}` }), words: `서버의 ${port}번 포트를 이미 쓰고 있어요` }
  }
  return undefined
}

/** root는 sudo로 돈 것 */
export function troubleOf(lines: readonly string[], root: boolean): string | undefined {
  // 끝의 줄에 까닭이 있다. 앞의 것은 지나간 다시 시도일 수 있다
  const text = lines.slice(-30).join('\n')
  const found = TROUBLES.find(([when]) => when.test(text))?.[1]
  if (!found) return undefined
  return root && found.startsWith('받을 수 없는') ? `${found}. 관리자 권한으로 돌 때는 내 계정의 docker 로그인을 쓰지 못해요` : found
}
