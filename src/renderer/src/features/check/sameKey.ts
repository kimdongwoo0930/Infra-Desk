// 지문 확인 창의 "같은 키" 한 줄
export const sameKeyNote = (names: string[]): string => {
  const who = names.length > 1 ? `${names[0]} 외 ${names.length - 1}대` : names[0]!
  return `같은 키의 서버가 있어요: ${who}. 다른 서버라면 신뢰하지 마세요`
}
