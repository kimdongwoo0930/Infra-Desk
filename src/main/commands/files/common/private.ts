// 임시 파일을 두는 폴더에 들어간 뒤에 보는 것

/**
 * 지금 폴더가 내 것이고 나만 들어간다. 다르면 code로 끝낸다. 위의 폴더의 setgid는 물려받아서(drwx--S---) 지난다
 */
export const onlyMine = (code: number): string[] => [`[ -O . ] || exit ${code}`, `case $(ls -ld .) in drwx------*|drwx--S---*) ;; *) exit ${code};; esac`]
