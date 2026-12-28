// 파일 이름의 차례. Finder처럼 숫자는 수로(file2 다음이 file10), 대소문자는 가리지 않고, 한글이 영어보다 앞
const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

/** 같은 자리로 나오는 이름(file1과 file01, A와 a)도 늘 같은 차례로 */
export const compareNames = (a: string, b: string): number => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)
