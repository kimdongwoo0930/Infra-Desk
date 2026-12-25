// 명령 글을 그대로 적어 둔다. 자리를 옮겨도 한 글자도 바뀌지 않아야 한다
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { posix } from 'node:path'
import { FACTS_COMMAND } from '../../src/main/commands/facts'
import { tailscaleApps } from '../../src/main/config/importFrom'
import { tailscaleCandidates } from '../../src/main/importFrom/tailscale/read'
import { convertCommand, lockCommand, rewriteTodo } from '../../src/main/keys/keyCommands'
import { forgetCommand } from '../../src/main/ssh/check/steps'
import { usePlatform } from '../../src/main/system/platform'
import { hostKeyFile } from '../../src/renderer/src/features/check/text'

const on = (name: string, run: () => void): void => {
  const back = usePlatform(name, { path: posix })
  try {
    run()
  } finally {
    back()
  }
}

test('서버 정보 읽기', () => {
  assert.equal(
    FACTS_COMMAND.text,
    `/bin/sh -c 'export LC_ALL=C PATH="$PATH:/usr/bin:/bin:/usr/sbin:/sbin"; echo @@infradesk:begin; echo "kernel=$(uname -s)"; echo "release=$(uname -r)"; echo "arch=$(uname -m)"; echo "hostname=$(uname -n)"; if [ -r /etc/os-release ]; then grep "^PRETTY_NAME=" /etc/os-release; fi; if [ -r /proc/uptime ]; then echo "uptime=$(cat /proc/uptime)"; fi; if command -v sw_vers >/dev/null 2>&1; then echo "mac=$(sw_vers -productName) $(sw_vers -productVersion)"; echo "boot=$(sysctl -n kern.boottime)"; echo "now=$(date +%s)"; fi; echo @@infradesk:end'`
  )
  assert.deepEqual([FACTS_COMMAND.label, FACTS_COMMAND.requester, FACTS_COMMAND.risk], ['서버 정보 읽기', 'app', 'read'])
})

test('키 파일 명령: 맥과 리눅스', () => {
  for (const name of ['darwin', 'linux']) {
    on(name, () => {
      assert.equal(lockCommand("/k/a b'c"), `chmod 600 '/k/a b'\\''c'`)
      assert.equal(convertCommand('/k/id'), `chmod 600 '/k/id' && ssh-keygen -p -f '/k/id'`)
      assert.equal(convertCommand('/k/id', '-m pem '), `chmod 600 '/k/id' && ssh-keygen -p -m pem -f '/k/id'`)
      assert.equal(lockCommand('/k/a\nb'), undefined)
      assert.equal(convertCommand('/k/a\u202eb'), undefined)
    })
  }
})

test('키 파일 명령: Windows', () =>
  on('win32', () => {
    assert.equal(lockCommand('C:\\k\\id'), undefined)
    assert.equal(convertCommand('C:\\k\\a b'), 'ssh-keygen -p -f "C:\\k\\a b"')
    assert.equal(convertCommand('C:\\k\\id', '-m pem '), 'ssh-keygen -p -m pem -f "C:\\k\\id"')
    for (const bad of ['a"b', 'a%b', 'a$b', 'a`b', 'a\nb']) assert.equal(convertCommand(bad), undefined, bad)
  }))

test('바꾸는 방법 안내', () => {
  assert.equal(rewriteTodo('X'), '이 명령은 키 파일을 고쳐 써요. 먼저 파일을 복사해 두고 X 를 실행해 주세요')
  assert.equal(rewriteTodo(undefined), '이 명령은 키 파일을 고쳐 써요. 먼저 파일을 복사해 두고 ssh-keygen -p -f 파일 를 실행해 주세요')
})

test('known_hosts에서 지우기', () => {
  assert.equal(forgetCommand('Box.Example.com', 22, 'mac'), 'ssh-keygen -R box.example.com')
  assert.equal(forgetCommand('box', 2222, 'mac'), "ssh-keygen -R '[box]:2222'")
  assert.equal(forgetCommand('box', 2222, 'linux'), "ssh-keygen -R '[box]:2222'")
  assert.equal(forgetCommand('box', 2222, 'windows'), 'ssh-keygen -R "[box]:2222"')
  assert.equal(forgetCommand('a;b', 22, 'mac'), undefined)
})

test('tailscale을 찾는 자리', () => {
  on('darwin', () => assert.deepEqual(tailscaleCandidates({}), ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale']))
  on('linux', () => assert.deepEqual(tailscaleCandidates({}), ['/usr/bin/tailscale']))
  on('win32', () => assert.deepEqual(tailscaleCandidates({ ProgramFiles: '/P' }), ['/P/Tailscale/tailscale.exe']))
  assert.equal(tailscaleApps.mac, '/Applications/Tailscale.app')
  assert.deepEqual(tailscaleApps.windows, ['Tailscale', 'tailscale-ipn.exe'])
})

test('지문을 서버에서 보는 명령', () => {
  const command = (type: string | undefined): string => `ssh-keygen -lf ${hostKeyFile(type)}`
  assert.equal(command('ED25519'), 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub')
  assert.equal(command('ECDSA P-256'), 'ssh-keygen -lf /etc/ssh/ssh_host_ecdsa_key.pub')
  assert.equal(command('RSA 3072'), 'ssh-keygen -lf /etc/ssh/ssh_host_rsa_key.pub')
  assert.equal(command(undefined), 'ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub')
})
