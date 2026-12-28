// 맥(/proc이 없는 곳): $r이나 그 안에 연결된 디스크가 없는 것이 확실할 때만 0으로 끝나는 글. 목록을 못 읽으면 있는 것으로 친다.
// 맥의 /bin/sh(bash 3.2)는 $( ) 안의 case에서 첫 )를 $( )의 끝으로 읽는다. case는 밖에 두고 (를 붙인다
export const MAC_NO_MOUNT = [
  `mount | sed -n 's/^.* on \\(\\/.*\\) ([^()]*)$/\\1/p' | {`,
  'n=',
  'while IFS= read -r m; do',
  'n=1',
  'case "$m/" in ("$r/"*) exit 1;; esac',
  'done',
  '[ -n "$n" ]',
  '}'
].join('\n')
