// 켜 보기를 돌려도 되는 컴퓨터인지. 설치한 앱은 그 컴퓨터의 진짜 데이터와 키체인을 쓰고, 설치는 있던 앱을 덮는다.
// 그래서 다 쓰고 버리는 GitHub의 기계에서, 앱이 아직 없을 때만
import { win32 } from 'node:path'

/** 설치 파일이 앱을 놓는 자리. 모르면 null */
export function installPlace(platform: string, env: NodeJS.ProcessEnv): string | null {
  if (platform === 'darwin') return '/Applications/InfraDesk.app'
  const local = env['LOCALAPPDATA']
  return platform === 'win32' && local ? win32.join(local, 'Programs', 'infradesk-app') : null
}

/** 돌리면 안 되는 까닭. 돌려도 되면 null. `CI`는 개발 도구가 사람의 컴퓨터에서도 흔히 붙여서 보지 않는다 */
export function smokeBlocked(env: NodeJS.ProcessEnv, platform: string, exists: (path: string) => boolean): string | null {
  if (env['GITHUB_ACTIONS'] !== 'true' || env['RUNNER_ENVIRONMENT'] !== 'github-hosted') {
    return 'GitHub이 빌려주는 기계에서만 돌려요. 이 컴퓨터의 앱을 덮고 진짜 데이터와 키체인을 쓰게 돼요'
  }
  const place = installPlace(platform, env)
  if (!place) return `앱을 설치할 자리를 몰라요 (${platform})`
  return exists(place) ? `앱이 이미 있어서 덮지 않고 멈춰요: ${place}` : null
}
