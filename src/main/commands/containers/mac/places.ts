// 맥에서 docker를 찾는 곳. '~/'로 시작하는 것은 로그인한 계정의 홈 아래
export const MAC_DOCKER_DIRS: readonly string[] = ['/usr/local/bin', '/opt/homebrew/bin', '~/.docker/bin', '~/.orbstack/bin', '/Applications/Docker.app/Contents/Resources/bin']
/** compose 파일을 찾을 때 홈 바로 아래에서 들어가지 않는 폴더. sshd가 읽으면 서버 화면에 권한 창이 뜰 수 있다 */
export const MAC_COMPOSE_SKIP: readonly string[] = ['Library', 'Desktop', 'Documents', 'Downloads', 'Pictures', 'Movies', 'Music', 'Public', 'Applications']
