// 배포한 앱은 디버깅 통로를 열지 않는다. 화면에 붙으면 화면이 할 수 있는 것(터미널의 서버 명령까지)을 다 할 수 있다
import type { CommandLine } from 'electron'

/** 화면에 붙는 두 길. 실행 인자로 켜진다 */
export const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe'] as const

/** 실행 인자로 받는 것은 화면이 나오지 않을 때 쓰는 이것뿐 */
const KEPT_SWITCHES = ['disable-gpu']

/**
 * 디버깅 말고도 화면의 보호를 푸는 스위치가 많아서(--js-flags, --enable-blink-features) 인자로 온 것을 모두 지운다.
 * argv에 있는 것만 지워서 Electron이 스스로 넣은 것은 남는다.
 * Chromium은 -- 말고 - 하나(Windows는 /도)도 스위치로 읽고, Windows는 이름을 소문자로 바꿔 둔다.
 * 인자의 앞뒤 빈칸은 잘라 읽어서(" --no-sandbox"도 켜진다) 여기서도 자른 글로 본다
 */
export function closeDebugging(commandLine: Pick<CommandLine, 'removeSwitch'>, argv: string[], windows: boolean): void {
  for (const name of DEBUG_SWITCHES) commandLine.removeSwitch(name)
  const mark = windows ? /^(--|-|\/)/ : /^--?/
  for (const given of argv.slice(1)) {
    const arg = given.trim()
    const prefix = mark.exec(arg)?.[0]
    if (!prefix) continue
    const written = arg.slice(prefix.length).split('=')[0]!
    const name = windows ? written.toLowerCase() : written
    if (name && !KEPT_SWITCHES.includes(name)) commandLine.removeSwitch(name)
  }
}
