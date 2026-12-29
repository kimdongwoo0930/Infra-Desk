// 남도 쓸 수 있는 폴더에서 덮어쓰는 동안 그 계정이 임시 파일과 임시 폴더를 계속 바꿔치기한다. 내 비밀 파일이 옮겨 담기면 안 된다
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { skipBoxed } from '../helpers/boxed-sshd'
import { ok } from '../helpers/files'
import { boxed } from './setup'

/**
 * 남의 흉내(perl: 맥의 renameatx_np로 두 이름을 한 번에 맞바꾼다). 남이 할 수 있는 것만 한다: 같이 쓰는 폴더의
 * 이름을 맞바꾼다. 우리 0700 폴더 안은 건드리지 않고, 함정 폴더 안은 남의 쓰기 권한이 있을 때만 바꾼다
 */
const ATTACKER = String.raw`
use Time::HiRes qw(time sleep);
my ($shared, $trap, $secret, $stop, $count) = @ARGV;
my $until = time + 55;
my ($swaps, $turn, %seen) = (0, 0);
sub swap { my ($a, $b) = @_; my $ok = syscall(488, -2, $a, -2, $b, 2) == 0; $swaps++ if $ok; return $ok }
sub names { opendir(my $d, $_[0]) or return (); my @all = grep { !/^\.\.?$/ } readdir $d; closedir $d; return @all }
while (!-e $stop && time < $until) {
  my ($name) = grep { /^\.infradesk-[0-9a-f]{24}$/ && !$seen{$_} } names($shared);
  if (!defined $name) { sleep 0.0002; next }
  $seen{$name} = 1;
  my ($path, $other) = ("$shared/$name", "$shared/.other$turn");
  my $folder = -d $path && !-l $path;
  next if $folder && ++$turn % 4 == 0;
  symlink($folder ? $trap : $secret, $other) or next;
  # 올린 뒤의 덮어쓰기 글이 뜰 때까지 걸린다. 이름이 없어지면 끝
  my $end = time + ($folder ? 0.3 : 0.6);
  while (time < $end) {
    swap($path, $other) or last;
    if ($folder && -l $path && (stat $trap)[2] & 022) {
      for my $inside (names($trap)) {
        my $file = "$trap/$inside";
        next if -l $file;
        symlink($secret, "$file.evil") and rename("$file.evil", $file) and $swaps++;
      }
    }
    swap($path, $other) or last;
  }
  # 링크가 우리 이름에 남았으면 되돌린다
  swap($path, $other) if -l $path;
  unlink $other if -l $other;
  $turn++;
}
open my $out, '>', $count; print $out $swaps; close $out;
`

test('덮어쓰는 동안 임시 파일과 폴더를 맞바꿔도 비밀이 옮겨 담기지 않는다 (100번)', { skip: skipBoxed || process.platform !== 'darwin', timeout: 60_000 }, async (t) => {
  const s = await boxed(t)
  const at = (name: string): string => join(s.server.box, name)
  const shared = s.at('www')
  const trap = at('trap')
  mkdirSync(shared)
  mkdirSync(trap)
  const text = 'PRIVATE KEY'
  writeFileSync(at('secret'), text, { mode: 0o600 })
  const local = join(s.into, 'index.html')
  const target = join(shared, 'index.html')
  const attacker = spawn('/usr/bin/perl', ['-e', ATTACKER, '--', shared, trap, at('secret'), at('stop'), at('count')], { stdio: 'inherit' })
  const closed = new Promise((resolve) => attacker.on('close', resolve))
  t.after(() => attacker.kill())
  let tries = 0
  let done = 0
  const from = Date.now()
  for (; tries < 100 && Date.now() - from < 40_000; tries++) {
    chmodSync(trap, 0o777)
    writeFileSync(local, `page ${tries}\n`)
    writeFileSync(target, 'old page\n')
    const look = ok(await s.transfers.lookUpload(s.id, shared, [local]).catch((error: unknown) => Promise.reject(error)))
    ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key }) => ({ key, do: 'overwrite' as const }))))
    const [line] = (await s.settled()).slice(-1)
    const now = readFileSync(target, 'utf8')
    assert.notEqual(now, text, `${tries}번째`)
    if (line!.state === 'done') {
      assert.equal(now, `page ${tries}\n`)
      done++
    }
  }
  writeFileSync(at('stop'), '')
  await closed
  assert.ok(existsSync(at('count')))
  t.diagnostic(`시도 ${tries}, 끝까지 된 것 ${done}, 맞바꾼 수 ${readFileSync(at('count'), 'utf8')}`)
  // 바쁜 컴퓨터에서는 40초 안에 100번을 못 채운다. 채운 만큼은 위에서 봤다
  assert.ok(tries >= 30, `${tries}번밖에 못 해 봤어요`)
  assert.ok(Number(readFileSync(at('count'), 'utf8')) > 0)
})
