import { macLocale } from '../../../config/terminal'

/** 일반 셸에 보내는 것과 같은 로캘 */
export const LOCALE = `LC_CTYPE=${macLocale}; export LC_CTYPE`
