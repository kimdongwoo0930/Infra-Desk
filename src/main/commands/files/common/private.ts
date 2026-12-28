// 임시 파일을 두는 폴더에 들어간 뒤에 보는 것

/**
 * 지금 폴더가 내 것인지. 아니면 refuse를 돌린다(끝내야 한다). root면 나만 들어가는지까지 본다. 위의 폴더의 setgid는
 * 물려받아서(drwx--S---) 지난다. 로그인한 사용자의 권한일 때는 보지 않는다: 권한을 저장하지 않는 디스크(exFAT, CIFS)는
 * mkdir -m 700이 안 먹고, 누가 보는지는 마운트가 정한다
 */
export const onlyMine = (refuse: string, root: boolean): string[] => [`[ -O . ] || ${refuse}`, ...(root ? [`case $(ls -ld .) in drwx------*|drwx--S---*) ;; *) ${refuse};; esac`] : [])]
