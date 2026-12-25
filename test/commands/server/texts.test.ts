// 서버에서 치는 명령 글. 자리를 옮겨도 한 글자도 바뀌지 않아야 한다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FACTS } from '../../../src/main/commands/server/linux/facts'
import { FACTS as MAC_FACTS } from '../../../src/main/commands/server/mac/facts'
import { FINISH, START } from '../../../src/main/commands/server/common/facts'
import { fingerprintCommand } from '../../../src/main/commands/server/common/hostKey'
import { FACTS_COMMAND } from '../../../src/main/commands/server/facts'

test('서버 정보 읽기', () => {
  assert.equal(
    FACTS_COMMAND.text,
    `/bin/sh -c 'export LC_ALL=C PATH="$PATH:/usr/bin:/bin:/usr/sbin:/sbin"; echo @@infradesk:begin; echo "kernel=$(uname -s)"; echo "release=$(uname -r)"; echo "arch=$(uname -m)"; echo "hostname=$(uname -n)"; if [ -r /etc/os-release ]; then grep "^PRETTY_NAME=" /etc/os-release; fi; if [ -r /proc/uptime ]; then echo "uptime=$(cat /proc/uptime)"; fi; if command -v sw_vers >/dev/null 2>&1; then echo "mac=$(sw_vers -productName) $(sw_vers -productVersion)"; echo "boot=$(sysctl -n kern.boottime)"; echo "now=$(date +%s)"; fi; echo @@infradesk:end'`
  )
  assert.deepEqual([FACTS_COMMAND.label, FACTS_COMMAND.requester, FACTS_COMMAND.risk], ['서버 정보 읽기', 'app', 'read'])
})

test("조각마다 /bin/sh -c '…' 안에 넣을 수 있다: ' \\ ! 와 줄바꿈이 없다", () => {
  for (const piece of [...START, ...FACTS, ...MAC_FACTS, ...FINISH]) assert.doesNotMatch(piece, /['\\!\r\n]/, piece)
})

test('지문을 서버에서 보는 명령', () => {
  assert.equal(fingerprintCommand('ED25519'), 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub')
  assert.equal(fingerprintCommand('ECDSA P-256'), 'ssh-keygen -lf /etc/ssh/ssh_host_ecdsa_key.pub')
  assert.equal(fingerprintCommand('RSA 3072'), 'ssh-keygen -lf /etc/ssh/ssh_host_rsa_key.pub')
})
