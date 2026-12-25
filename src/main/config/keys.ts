// 키 파일을 읽을 때의 상한

/** 보안. 키 파일 크기(byte). 늘리면 키가 아닌 큰 파일도 읽어 푼다 */
export const keyFileMaxBytes = 128 * 1024
/** 보안. 암호 걸린 키를 푸는 횟수(bcrypt rounds). 늘리면 그만큼 오래 걸리는 키도 받는다 (100회에 약 1초) */
export const kdfRoundsMax = 500
/** 보안. agent의 키를 고르는 공개키 파일의 크기(byte). RSA 16384도 3KB쯤이다 */
export const publicKeyFileMaxBytes = 16 * 1024
