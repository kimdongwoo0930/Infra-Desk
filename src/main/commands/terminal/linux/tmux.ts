/** 로캘이 하나도 없는 서버는 셸에 친 한글이 깨진다. 하나라도 있으면 건드리지 않는다 */
export const LOCALE = 'if [ -z "$LC_ALL$LC_CTYPE$LANG" ] && locale -a 2>/dev/null | grep -qix -e C.UTF-8 -e C.utf8; then LC_CTYPE=C.UTF-8; export LC_CTYPE; fi'
