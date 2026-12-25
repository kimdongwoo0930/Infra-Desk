// config의 IdentityAgent에 적는 것. 맥·리눅스는 소켓 경로, Windows는 이름 있는 파이프만 받는다
const windows = process.platform === 'win32'

/** written: config에 적는 글. saved: 앱이 저장하는 모양 (home은 그 시험의 홈) */
export const agentAt = (name: string, home = '~'): { written: string; saved: string } =>
  windows ? { written: `//./pipe/${name}`, saved: `\\\\.\\pipe\\${name}` } : { written: `~/${name}`, saved: `${home}/${name}` }
