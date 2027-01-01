// 터미널 위 줄의 이름표와 말풍선의 글. React를 가져오지 않는다
import type { TerminalMode, TmuxInstall } from '../../../../shared/models'
import { tmuxMinVersion } from '../../../../shared/config/terminal'

const PLAIN = '끊기면 이어지지 않아요'
/** 설치를 권하지 않는 까닭. 띠 대신 말풍선에만 */
const NO_INSTALL: Record<Extract<TmuxInstall, { ok: false }>['why'], string> = {
  manager: '서버에 tmux가 없고, 설치 관리자를 찾지 못했어요',
  sudo: '서버에 tmux가 없고, 설치할 sudo도 없어요',
  distro: `서버에 tmux가 없어요. 이 배포판의 것은 ${tmuxMinVersion.join('.')}보다 낮아요`
}

const WHY: Record<Extract<TerminalMode, { kind: 'shell' }>['why'], string> = {
  missing: `서버에 tmux가 없어요. ${PLAIN}`,
  old: `서버의 tmux가 ${tmuxMinVersion.join('.')}보다 낮아요. ${PLAIN}`,
  off: `설정에서 tmux를 꺼 뒀어요. ${PLAIN}`,
  failed: `tmux로 열지 못했어요. ${PLAIN}`
}

export const badgeOf = (mode: TerminalMode): { label: string; why: string } =>
  mode.kind === 'box'
    ? { label: '컨테이너', why: `컨테이너 안의 셸이에요. ${PLAIN}` }
    : mode.kind === 'tmux'
    ? { label: 'tmux', why: '끊겨도 서버에서 계속 돌아요' }
    : { label: '일반 셸', why: mode.why === 'missing' && mode.install && !mode.install.ok ? `${NO_INSTALL[mode.install.why]}. ${PLAIN}` : WHY[mode.why] }
