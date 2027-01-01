// 환경변수를 가리는 규칙. 여기에 걸리는 것은 눈 단추로도 보여 주지 않는다
const SECRET_NAME = /TOKEN|KEY|SECRET|PASSWORD|URL|PASS|PWD|CREDENTIAL|DSN|AUTH|PRIVATE/i
/** 주소에 넣은 이름과 비밀번호(://이름:비밀번호@) */
const IN_ADDRESS = /:\/\/[^\s]*:[^\s]*@/

/** 이름이나 값이 비밀값일 수 있다. 값은 자르기 전의 것을 준다 */
export const alwaysMasked = (name: string, value: string): boolean => SECRET_NAME.test(name) || IN_ADDRESS.test(value)
