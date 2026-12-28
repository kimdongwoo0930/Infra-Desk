// 덮어쓰기의 임시 폴더, 다시 붙지 않기, 앞의 덮어쓰기와 겹치기. 진짜 sshd 상자에서만
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { skipBoxed } from '../helpers/boxed-sshd'
import { ok } from '../helpers/files'
import { until } from '../helpers/pool'
import { boxed } from './setup'

const mode = (path: string): number => statSync(path).mode & 0o7777

for (const trap of ['내 다른 폴더', '그 폴더 자신'] as const) {
  test(`임시 폴더의 이름이 남이 쓸 수 있는 곳(${trap})으로 가는 링크가 되면 아무것도 덮지 않고 권한도 바꾸지 않는다`, { skip: skipBoxed }, async (t) => {
    const s = await boxed(t, { uploadParallel: 1 }, { slow: { rate: 1_000_000 } })
    const shared = s.at('www')
    const mine = join(s.server.box, 'my-project')
    const pick = join(s.into, 'pick')
    for (const folder of [shared, mine, pick, join(shared, 'pick')]) mkdirSync(folder)
    chmodSync(shared, 0o775)
    chmodSync(mine, 0o775)
    for (const name of ['f0', 'f1']) {
      writeFileSync(join(pick, name), 'n'.repeat(1_500_000))
      writeFileSync(join(shared, 'pick', name), 'old')
    }
    const look = ok(await s.transfers.lookUpload(s.id, shared, [pick]))
    ok(await s.transfers.start(s.id, look.ticket, look.same.map(({ key, canMerge }) => ({ key, do: canMerge ? ('merge' as const) : ('overwrite' as const) }))))
    const holding = (): string | undefined => readdirSync(shared).find((name) => name.startsWith('.infradesk-') && statSync(join(shared, name)).isDirectory() && readdirSync(join(shared, name)).length > 0)
    await until(() => holding() !== undefined, '임시 파일이 생김')
    const name = holding()!
    renameSync(join(shared, name), join(shared, '.moved'))
    symlinkSync(trap === '내 다른 폴더' ? mine : '.', join(shared, name))
    const [line] = await s.settled()
    for (const file of ['f0', 'f1']) assert.equal(readFileSync(join(shared, 'pick', file), 'utf8'), 'old')
    assert.equal(mode(shared), 0o775)
    assert.equal(mode(mine), 0o775)
    assert.equal(line!.state, 'stopped')
    assert.match(line!.message!, /임시 폴더가 바뀌어서/)
  })
}
