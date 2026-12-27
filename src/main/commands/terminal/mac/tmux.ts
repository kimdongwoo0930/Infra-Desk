import { macLocale } from '../../../config/terminal'

/** 일반 셸에 보내는 것과 같은 로캘 */
export const LOCALE = `LC_CTYPE=${macLocale}; export LC_CTYPE`

/** brew는 sudo로 돌리지 않는다 */
export const INSTALL = { has: 'brew', manager: 'brew', command: 'brew install tmux' } as const
