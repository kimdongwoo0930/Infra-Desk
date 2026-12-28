// 리눅스: $r이나 그 안에 연결된 디스크가 없는 것이 확실할 때만 0으로 끝나는 글. 볼 수 없으면 있는 것으로 친다.
// mountinfo는 공백, 탭, 줄바꿈, \를 8진수로 적는다
export const LINUX_NO_MOUNT = [
  `D="$r" LC_ALL=C awk '`,
  'BEGIN { d = ENVIRON["D"] }',
  '{ n = split($5, a, /\\\\/); m = a[1]; seen = 1',
  '  for (i = 2; i <= n; i++) { c = substr(a[i], 1, 3); rest = substr(a[i], 4)',
  '    if (c == "040") m = m " " rest; else if (c == "011") m = m "\\t" rest; else if (c == "012") m = m "\\n" rest; else if (c == "134") m = m "\\\\" rest; else m = m "\\\\" a[i] }',
  '  if (m == d || index(m, d "/") == 1) found = 1 }',
  `END { exit (seen && !found) ? 0 : 1 }' /proc/self/mountinfo`
].join('\n')
