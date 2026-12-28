// 시험이 새로 쓰는 가짜 명령. 맥은 새 실행 파일을 처음 켤 때 보안 검사를 하고 검사가 한 줄로 서서, 나란히 돌면 2초쯤 걸린다.
// 시간을 재는 일 안에서 그 첫 실행이 일어나지 않게, 쓰자마자 아무 일도 하지 않고 끝나는 길로 한 번 돌려 둔다.
// 내용을 바꾸려면 이 함수로 다시 쓴다
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, writeFileSync } from 'node:fs'

const WARM = '__idr_warm__'

/** body는 #!/bin/sh 다음의 글 */
export function fakeCommand(path: string, body: string): string {
  writeFileSync(path, `#!/bin/sh\n[ "$1" = ${WARM} ] && exit 0\n${body}`)
  chmodSync(path, 0o755)
  if (process.platform !== 'win32') {
    const ran = spawnSync(path, [WARM], { timeout: 30_000 })
    assert.equal(ran.status, 0, `${path}를 돌려 두지 못했어요: ${ran.error?.message ?? ran.stderr}`)
  }
  return path
}
