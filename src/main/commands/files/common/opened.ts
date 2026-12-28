// /proc이 없는 맥(BSD)에서 덮어쓸 때. 이름으로 다시 열면 그사이 링크로 바꿔 놓은 다른 파일에 쓸 수 있어서,
// 한 번 연 파일이 그 이름의 것인지 보고(맥의 stat은 링크를 따라가지 않는다) 그 뒤에는 연 것만 쓴다

export const sameAsOpened = {
  /** 뒤에 경로를 주면 그 이름의 것, 표준 입력을 주면 연 것의 장치와 inode */
  id: '/usr/bin/stat -f %d:%i'
}

/** can_empty: 연 파일을 비울 수 있는지(비우기 시작하기 전에 본다). empty N: N번으로 연 파일을 비운다 */
export const emptyOpened: string[] = [
  'can_empty() { [ -x /usr/bin/truncate ] || [ -x /usr/bin/perl ]; }',
  'empty() {',
  'if [ -x /usr/bin/truncate ]; then /usr/bin/truncate -s 0 "/dev/fd/$1"',
  `else /usr/bin/perl -e 'truncate(STDOUT, 0) or exit 1' >&"$1"; fi`,
  '}'
]
