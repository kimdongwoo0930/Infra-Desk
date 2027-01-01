// 사용자나 서버가 준 경로를 셸에 글자 그대로 넘긴다. shQuoted는 앱이 /bin/sh에 보내는 글에, typedQuoted는 사용자의 셸이 읽는 글에 쓴다
export const shQuoted = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`

/**
 * 사용자의 셸이 읽는 글(터미널에 넣거나 복사해 주는 명령)에 쓴다. fish는 작은따옴표 안의 \'와 \\를, csh는 !를 다르게 읽어서
 * 그 셋은 따옴표 밖에 \로 적는다. 어느 셸에서나 같은 뜻이다
 */
export const typedQuoted = (value: string): string => `'${value.replace(/['\\!]/g, (c) => `'\\${c}'`)}'`

/** 둘로 나눠 적는다: 서버가 xtrace나 verbose로 셸이 도는 글을 찍어도 우리가 기다리는 표시가 그대로 나오지 않게 */
export const shSplit = (value: string): string => `${shQuoted(value.slice(0, value.length >> 1))}${shQuoted(value.slice(value.length >> 1))}`
