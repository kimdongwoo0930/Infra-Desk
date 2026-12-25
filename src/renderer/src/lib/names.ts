/** '테스트서버', 여러 대면 '테스트서버 외 1대' */
export const namesText = (names: string[]): string => (names.length > 1 ? `${names[0]} 외 ${names.length - 1}대` : (names[0] ?? ''))
