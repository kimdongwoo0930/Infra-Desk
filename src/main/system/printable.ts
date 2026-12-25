// 남이 만든 글(서버의 답, 설정 파일, 기기 이름)을 화면에 보여도 되게. 제어 문자, 방향 바꿈 같은 안 보이는 문자, 줄 바꿈을 뺀다
export const printable = (value: string): string => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
