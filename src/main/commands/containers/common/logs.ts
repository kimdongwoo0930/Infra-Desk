// 컨테이너 하나의 로그. 일반 권한의 글과 root의 글이 같다(frame.ts). 화면을 닫으면 표준 입력이 닫혀
// 서버의 docker도 끝난다(stoppable). 쏟아질 때는 서버에서 덜어 내서 선과 다른 읽기를 막지 않는다
import { containerLogBurstBytes, containerLogRateBytes } from '../../../config/containers'
import { stoppable } from '../../files/common/stoppable'
import { shQuoted } from '../../quote'
import type { Script } from '../../run'
import type { DockerPlaces } from '../places'
import { BEGIN, END, setup, use } from './frame'

/** 덜어 낸 줄 수를 알리는 줄. 로그의 줄에는 모두 시각이 붙어서 컨테이너가 흉내 낼 수 없다 */
export const SKIPPED = '@@infradesk:skipped'

/**
 * 표준 입력을 0.1초마다 내보낸다. 모은 것이 지금 보낼 수 있는 양(초마다 rate, 쌓이는 것은 burst까지)보다 많으면
 * 오래된 줄부터 버리고 몇 줄인지 적는다. 줄바꿈 없는 긴 글은 앞만 남긴다
 */
const THIN = [
  'use Time::HiRes qw(time);',
  'my ($rate, $burst) = @ARGV;',
  'binmode STDIN; binmode STDOUT; $| = 1;',
  'my ($buf, $tokens, $last, $drop, $told, $open) = ("", $burst, time, 0, 0, 1);',
  'my $in = ""; vec($in, fileno(STDIN), 1) = 1;',
  'sub trim {',
  '  my ($keep) = @_; return if length($buf) <= $keep;',
  '  my $at = index($buf, "\\n", length($buf) - $keep - 1);',
  '  if ($at < 0) { $buf = substr($buf, 0, 65536) if length($buf) > $burst; return }',
  '  my $gone = substr($buf, 0, $at + 1, ""); $drop += ($gone =~ tr/\\n//);',
  '}',
  // 버린 수는 1초에 한 번만 적는다. 쏟아지는 동안 줄 사이마다 끼지 않게
  'sub put {',
  '  my $now = time; $tokens += ($now - $last) * $rate; $tokens = $burst if $tokens > $burst; $last = $now;',
  '  trim($tokens > 0 ? int($tokens) : 0);',
  '  my $to = rindex($buf, "\\n") + 1;',
  // 큰따옴표 안의 @는 배열이라 작은따옴표로
  `  if ($drop && $now - $told >= 1) { print '${SKIPPED}', " $drop\\n"; $drop = 0; $told = $now }`,
  '  my $out = substr($buf, 0, $to, ""); $tokens -= length($out); print $out;',
  '}',
  'my $next = time + 0.1;',
  'while ($open) {',
  '  my $wait = $next - time;',
  '  if ($wait > 0 && select(my $ready = $in, undef, undef, $wait) > 0) {',
  '    $open = sysread(STDIN, $buf, 65536, length($buf));',
  '    trim($burst * 2) if length($buf) > $burst * 4;',
  '  }',
  '  if (time >= $next) { put(); $next = time + 0.1 }',
  '}',
  '$told = 0; put(); print $buf;'
].join('\n')

export interface LogScriptRequest {
  /** 16진수 64자 */
  id: string
  tail: number
  follow: boolean
  since?: string
}

export interface LogLimits {
  /** 시험만 */
  rateBytes?: number
  burstBytes?: number
}

const ID = /^[0-9a-f]{64}$/
const SINCE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?(Z|[+-]\d\d:\d\d)$/

export function containerLogScript(docker: string, host: string, places: DockerPlaces, { id, tail, follow, since }: LogScriptRequest, { rateBytes = containerLogRateBytes, burstBytes = containerLogBurstBytes }: LogLimits = {}): (root: boolean) => Script {
  if (!ID.test(id) || !Number.isSafeInteger(tail) || tail < 0 || (since !== undefined && !SINCE.test(since))) throw new TypeError('로그를 읽을 수 없는 값이에요')
  const options = ['--timestamps', `--tail ${tail}`, follow ? '--follow' : '', since === undefined ? '' : `--since ${shQuoted(since)}`].filter(Boolean).join(' ')
  return (root) => ({
    label: '컨테이너 로그 읽기',
    script:
      [
        ...setup(places),
        ...use(docker, host, places),
        // perl은 있고 Time::HiRes만 없는 서버(rockylinux의 perl-interpreter)가 있다. 그때는 덜어 내지 않는다
        `thin() { if perl -MTime::HiRes -e 1 >/dev/null 2>&1; then perl -e ${shQuoted(THIN)} ${Math.ceil(rateBytes)} ${Math.ceil(burstBytes)}; else cat; fi; }`,
        'echo',
        `echo ${BEGIN}`,
        // stoppable이 /proc을 glob으로 훑는다
        'set +f',
        ...stoppable([`if [ -n "$d" ]; then { "$d" -H "$h" logs ${options} ${id} 2>&1; printf '\\n${END} %s\\n' "$?"; } | thin; fi`], root)
      ].join('\n') + '\n',
    requester: 'user',
    risk: 'read',
    stoppable: true
  })
}
