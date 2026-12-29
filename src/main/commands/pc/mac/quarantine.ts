// 받은 파일에 "인터넷에서 받음" 표시를 붙이는 명령. macOS 15.8과 26.7.3에서 0081이 붙은 스크립트는
// 터미널에서 그대로 실행되고 0086은 막히니 0081로만 붙인다
const AGENT = 'InfraDesk'

/** 표시의 값. 서버 이름·주소·경로는 넣지 않는다. seconds: 지금(초), id: 파일마다 새 UUID */
export const quarantineValue = (seconds: number, id: string): string => `0081;${seconds.toString(16)};${AGENT};${id.toUpperCase()}`

/** -s: path가 링크면 가리키는 것이 아니라 링크에 붙인다 */
export const markCommand = (path: string, value: string): { file: string; args: string[] } => ({
  file: '/usr/bin/xattr',
  args: ['-w', '-s', 'com.apple.quarantine', value, path]
})
