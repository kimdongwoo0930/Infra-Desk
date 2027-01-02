// compose 파일의 이름. docker가 -f 없이 고르는 차례대로
export const BASE_NAMES: readonly string[] = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml']
export const OVERRIDE_NAMES: readonly string[] = ['compose.override.yml', 'compose.override.yaml', 'docker-compose.override.yml', 'docker-compose.override.yaml']

/** 이 파일로 띄울 수 있다(파일 트리의 [compose로 띄우기]). override는 혼자 띄우지 않는다 */
export const canBringUp = (name: string): boolean => /\.ya?ml$/.test(name) && !OVERRIDE_NAMES.includes(name)
