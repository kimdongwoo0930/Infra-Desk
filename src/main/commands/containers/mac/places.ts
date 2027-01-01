// 맥에서 docker를 찾는 곳. '~/'로 시작하는 것은 로그인한 계정의 홈 아래
export const MAC_DOCKER_DIRS: readonly string[] = ['/usr/local/bin', '/opt/homebrew/bin', '~/.docker/bin', '~/.orbstack/bin', '/Applications/Docker.app/Contents/Resources/bin']
