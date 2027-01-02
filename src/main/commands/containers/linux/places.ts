// 리눅스에서 docker를 찾는 곳. SSH의 짧은 PATH에 없을 수 있어서 PATH 다음에 본다
export const LINUX_DOCKER_DIRS: readonly string[] = ['/usr/bin', '/usr/local/bin', '/snap/bin']
/** compose 파일을 찾을 때 홈 바로 아래에서 들어가지 않는 폴더 */
export const LINUX_COMPOSE_SKIP: readonly string[] = []
