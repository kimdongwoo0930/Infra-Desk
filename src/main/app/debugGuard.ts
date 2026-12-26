// 배포한 앱은 디버깅 통로를 열지 않는다. 화면에 붙으면 화면이 할 수 있는 것(터미널의 서버 명령까지)을 다 할 수 있다
import type { CommandLine } from 'electron'

/** 화면에 붙는 두 길. 실행 인자로 켜진다 */
export const DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe'] as const

export function closeDebugging(commandLine: Pick<CommandLine, 'removeSwitch'>): void {
  for (const name of DEBUG_SWITCHES) commandLine.removeSwitch(name)
}
