// 출시 순서의 안전장치: 시험을 지난 main의 커밋만 초안이 되고, 켜 보기는 버려지는 기계에서만. 켜 보기 자체는 돌리지 않는다
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { installPlace, smokeBlocked } from '../../scripts/smoke/guard'

const HOSTED = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted', LOCALAPPDATA: 'C:\\Users\\runneradmin\\AppData\\Local' }
const nothing = (): boolean => false

test('켜 보기는 GitHub이 빌려주는 기계에서만. CI=1만으로는 돌지 않는다', () => {
  for (const platform of ['darwin', 'win32']) {
    assert.equal(smokeBlocked(HOSTED, platform, nothing), null, platform)
    for (const env of [
      {},
      { CI: '1' },
      { CI: 'true', GITHUB_ACTIONS: 'true' },
      { ...HOSTED, RUNNER_ENVIRONMENT: 'self-hosted' },
      { ...HOSTED, GITHUB_ACTIONS: '1' },
      { RUNNER_ENVIRONMENT: 'github-hosted' }
    ]) {
      assert.match(smokeBlocked({ LOCALAPPDATA: HOSTED.LOCALAPPDATA, ...env }, platform, nothing)!, /GitHub/, JSON.stringify(env))
    }
  }
})

test('설치 자리에 앱이 이미 있으면 덮지 않는다. 자리를 모르면 돌지 않는다', () => {
  for (const [platform, place] of [['darwin', '/Applications/InfraDesk.app'], ['win32', `${HOSTED.LOCALAPPDATA}\\Programs\\infradesk-app`]] as const) {
    assert.equal(installPlace(platform, HOSTED), place)
    const asked: string[] = []
    assert.match(smokeBlocked(HOSTED, platform, (path) => (asked.push(path), true))!, /이미 있어서/)
    assert.deepEqual(asked, [place])
  }
  assert.match(smokeBlocked({ ...HOSTED, LOCALAPPDATA: undefined }, 'win32', nothing)!, /몰라요/)
  assert.match(smokeBlocked(HOSTED, 'linux', nothing)!, /몰라요/)
})

const workflow = (name: string): string => readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8').replaceAll('\r\n', '\n')

test('릴리스는 main에 있는 커밋만, 두 OS의 시험을 지난 뒤에 만든다', () => {
  const release = workflow('release')
  assert.match(release, /fetch-depth: 0\n[\s\S]*git merge-base --is-ancestor HEAD origin\/main/)
  assert.match(release, /\n  check:\n    needs: notes\n    uses: \.\/\.github\/workflows\/check\.yml\n    permissions:\n      contents: read\n/)
  assert.match(release, /\n  build:\n    needs: \[notes, check\]\n/)
  assert.match(release, /\n  draft:\n    needs: build\n/)
  // 앞이 실패해도 이어 가는 조건이 없다
  assert.doesNotMatch(release, /^\s*(if|continue-on-error):/m)
  assert.match(workflow('check'), /\n  workflow_call:\n/)
})

test('밖의 액션은 커밋 SHA로 고정하고, 태그 이름은 명령에 끼워 넣지 않는다', () => {
  for (const name of ['check', 'build', 'release']) {
    const text = workflow(name)
    for (const [, used] of text.matchAll(/uses: (\S+)/g)) assert.match(used!, /^(\.\/|[\w./-]+@[0-9a-f]{40}$)/, `${name}: ${used}`)
    assert.doesNotMatch(text, /\$\{\{\s*github\.(ref|ref_name|head_ref)\b/, name)
  }
})
