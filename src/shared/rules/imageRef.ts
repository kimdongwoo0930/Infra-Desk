/** docker에 넘겨도 되는 이미지의 이름이나 번호. '-'로 시작하지 않아 옵션으로 읽히지 않는다 */
export const IMAGE_REF = /^[A-Za-z0-9][A-Za-z0-9_.\/:@-]{0,400}$/

/** 같은 것을 가리키는 이름끼리 견줄 수 있게: 'redis' → 'redis:latest' */
export function fullImageName(ref: string): string {
  const name = ref.replace(/^docker\.io\//, '').replace(/^library\//, '')
  return name.includes('@') || name.slice(name.lastIndexOf('/') + 1).includes(':') ? name : `${name}:latest`
}
