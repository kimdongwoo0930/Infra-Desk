// 사용자나 서버가 준 경로를 POSIX 셸에 글자 그대로 넘긴다. 화면에 복사해 줄 명령과 앱이 /bin/sh에 보내는 글이 같이 쓴다
export const shQuoted = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`
