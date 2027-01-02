// [띄우기]의 칸: 확인, 명령 나누기, 보여 줄 `docker run` 한 줄. 화면과 main이 같은 것을 쓴다(main은 화면을 믿지 않고 다시 확인한다)
import { runCommandMaxChars, runEnvMax, runEnvNameMaxChars, runEnvValueMaxChars, runMountsMax, runNameMaxChars, runNetworksMax, runPortsMax } from '../config/limits'
import type { RestartChoice, RunMount, RunPort, RunSpec } from '../models/containers'

export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]+$/
const NETWORK = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/
const IP = /^(\d{1,3}(\.\d{1,3}){3}|[0-9A-Fa-f]{0,4}(:[0-9A-Fa-f]{0,4}){2,7})$/
export const RESTARTS: readonly RestartChoice[] = ['no', 'on-failure', 'unless-stopped', 'always']
/** --mount는 쉼표와 따옴표로 칸을 나눈다. 제어 글자도 받지 않는다 */
const BAD_PATH = /[,"\x00-\x1f\x7f-\x9f\u2028\u2029\ufffd]/

const portNumber = (text: string): boolean => /^\d{1,5}$/.test(text) && Number(text) >= 1 && Number(text) <= 65_535

/** 따옴표를 아는 만큼만 나눈다: '…', "…", 따옴표 밖의 \x. 따옴표가 안 닫혔으면 undefined */
export function splitCommand(text: string): string[] | undefined {
  const words: string[] = []
  let word: string | undefined
  let quote = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quote) {
      if (c === quote) quote = ''
      else if (c === '\\' && quote === '"' && (text[i + 1] === '"' || text[i + 1] === '\\')) word += text[++i]!
      else word += c
    } else if (c === "'" || c === '"') {
      quote = c
      word ??= ''
    } else if (c === ' ' || c === '\t') {
      if (word !== undefined) words.push(word)
      word = undefined
    } else if (c === '\\' && i + 1 < text.length) word = (word ?? '') + text[++i]!
    else word = (word ?? '') + c
  }
  if (quote) return undefined
  if (word !== undefined) words.push(word)
  return words
}

/** 넣는 것만. 비워 둔 줄은 뺀다 */
export const usedPorts = (ports: readonly RunPort[]): RunPort[] => ports.filter((one) => one.host !== '')
export const usedMounts = (mounts: readonly RunMount[]): RunMount[] => mounts.filter((one) => one.source !== '')
export const usedEnv = (env: RunSpec['env']): RunSpec['env'] => env.filter((one) => one.value !== '')

export const envName = (name: string): boolean => name.length <= runEnvNameMaxChars && ENV_NAME.test(name)

export const WIPED_WORDS = '값을 지웠어요. 다시 넣어 주세요'

/** 틀린 칸 → 까닭. 열쇠는 'name', 'port.0', 'mount.0', 'env.0', 'network', 'command', 'restart' */
export function checkRun({ name, ports, mounts, env, networks, restart, command }: RunSpec): Record<string, string> {
  const errors: Record<string, string> = {}
  if (name.length > runNameMaxChars || !NAME.test(name)) errors['name'] = '영문·숫자로 시작하는 두 글자 이상(._- 가능)'
  if (!RESTARTS.includes(restart)) errors['restart'] = '골라 주세요'

  if (networks.length > runNetworksMax || networks.some((one) => !NETWORK.test(one)) || new Set(networks).size !== networks.length) errors['network'] = '네트워크 이름을 확인해 주세요'
  else if (networks.length > 1 && networks.some((one) => one === 'host' || one === 'none')) errors['network'] = 'host와 none은 혼자만 쓸 수 있어요'

  const taken = new Set<string>()
  ports.forEach((one, i) => {
    if (one.host === '') return
    const key = `port.${i}`
    if (!portNumber(one.host) || !portNumber(one.container)) errors[key] = '1~65535의 번호를 넣어 주세요'
    else if (one.proto !== 'tcp' && one.proto !== 'udp') errors[key] = 'tcp나 udp예요'
    else if (one.ip !== '' && !IP.test(one.ip)) errors[key] = '주소를 확인해 주세요'
    else if (networks.includes('host')) errors[key] = 'host 네트워크에서는 포트를 따로 열지 않아요'
    else {
      const same = `${one.ip} ${one.host} ${one.proto}`
      if (taken.has(same)) errors[key] = '같은 호스트 포트가 있어요'
      taken.add(same)
    }
  })
  if (usedPorts(ports).length > runPortsMax) errors['port.0'] = `${runPortsMax}개까지예요`

  const targets = new Set<string>()
  mounts.forEach((one, i) => {
    if (one.source === '') return
    const key = `mount.${i}`
    if (BAD_PATH.test(one.source) || BAD_PATH.test(one.target)) errors[key] = '쉼표·따옴표·제어 글자는 넣을 수 없어요'
    else if (!one.source.startsWith('/') && !NAME.test(one.source)) errors[key] = '볼륨 이름이나 /로 시작하는 경로를 넣어 주세요'
    else if (!one.target.startsWith('/') || one.target === '/') errors[key] = '컨테이너 자리는 /로 시작해요'
    else if (targets.has(one.target)) errors[key] = '같은 컨테이너 자리가 있어요'
    targets.add(one.target)
  })
  if (usedMounts(mounts).length > runMountsMax) errors['mount.0'] = `${runMountsMax}개까지예요`

  const names = new Set<string>()
  env.forEach((one, i) => {
    const key = `env.${i}`
    // 값이 비어 있어도 이름 칸에 값을 넣은 것은 알린다
    if (one.name !== '' && !envName(one.name)) errors[key] = one.name.length > runEnvNameMaxChars ? `이름은 ${runEnvNameMaxChars}자까지예요` : '이름은 영문·숫자·_로 적어 주세요'
    // 잠금이 지운 줄은 다시 채우거나 지울 때까지
    else if (one.wiped && one.value === '') errors[key] = WIPED_WORDS
    if (errors[key] || one.value === '') return
    if (!envName(one.name)) errors[key] = '이름은 영문·숫자·_로 적어 주세요'
    else if (/[\r\n\0]/.test(one.value)) errors[key] = '값에 줄바꿈은 넣을 수 없어요'
    else if (one.value.length > runEnvValueMaxChars) errors[key] = '값이 너무 길어요'
    else if (names.has(one.name)) errors[key] = '같은 이름이 있어요'
    names.add(one.name)
  })
  if (usedEnv(env).length > runEnvMax) errors['env.0'] = `${runEnvMax}개까지예요`

  if (command.length > runCommandMaxChars || /[\x00-\x08\x0a-\x1f\x7f]/.test(command)) errors['command'] = '한 줄로 적어 주세요'
  else if (splitCommand(command) === undefined) errors['command'] = '따옴표가 닫히지 않았어요'
  return errors
}

/** -p의 값 */
export const portArg = ({ ip, host, container, proto }: RunPort): string => `${ip === '' ? '' : `${ip.includes(':') ? `[${ip}]` : ip}:`}${Number(host)}:${Number(container)}${proto === 'udp' ? '/udp' : ''}`

export const mountArg = ({ source, target, readonly }: RunMount): string => `type=${source.startsWith('/') ? 'bind' : 'volume'},source=${source},target=${target}${readonly ? ',readonly' : ''}`

const shown = (word: string): string => (/^[A-Za-z0-9_.,:=\/@\[\]-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`)

/** 같은 뜻의 `docker run` 한 줄. 환경변수는 이름만, 명령은 … */
export function runLine(spec: RunSpec, image: string): string {
  return [
    'docker run -d --name',
    shown(spec.name),
    ...(spec.restart === 'no' ? [] : ['--restart', spec.restart]),
    ...spec.networks.flatMap((one) => ['--network', shown(one)]),
    ...usedPorts(spec.ports).flatMap((one) => ['-p', shown(portArg(one))]),
    ...usedMounts(spec.mounts).flatMap((one) => ['--mount', shown(mountArg(one))]),
    ...usedEnv(spec.env).flatMap((one) => ['-e', shown(one.name)]),
    shown(image),
    ...(spec.command.trim() ? ['…'] : [])
  ].join(' ')
}
