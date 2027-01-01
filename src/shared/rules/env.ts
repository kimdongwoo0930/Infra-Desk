// 환경변수를 가리는 규칙. 여기에 걸리는 것은 눈 단추로도 보여 주지 않는다
// 여기의 정규식은 서버가 준 긴 글에 돌아서, 되풀이되는 글에도 한 번 훑는 만큼만 걸리는 모양이어야 한다
const SECRET_NAME = /TOKEN|KEY|SECRET|PASSWORD|URL|PASS|PWD|CREDENTIAL|DSN|AUTH|PRIVATE|WEBHOOK|JWT|COOKIE|SALT|SEED|CONNECTION_?STRING|CONN_?STR|(?<![a-z0-9])PAT(?![a-z0-9])/i
/** 값에 비밀번호나 열쇠가 적힌 모양. 마지막 것은 주소의 이름 자리에 토큰을 넣은 것 */
const SECRET_VALUE = /password=|password"\s*:|-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY|https?:\/\/[^\s/?#]*@/i

/** 주소에 넣은 이름과 비밀번호(://이름:비밀번호@). 정규식으로 하면 되풀이되는 글에서 길이의 세제곱이 걸린다 */
function inAddress(value: string): boolean {
  for (const piece of value.split(/\s+/)) {
    const scheme = piece.indexOf('://')
    if (scheme < 0) continue
    const colon = piece.indexOf(':', scheme + 3)
    if (colon >= 0 && piece.lastIndexOf('@') > colon) return true
  }
  return false
}

/** 이름이나 값이 비밀값일 수 있다. 값은 자르기 전의 것을 준다 */
export const alwaysMasked = (name: string, value: string): boolean => SECRET_NAME.test(name) || SECRET_VALUE.test(value) || inAddress(value)
