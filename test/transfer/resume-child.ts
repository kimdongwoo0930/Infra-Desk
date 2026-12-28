// 따로 띄우는 프로세스: 전송을 돌리다 부모에게 SIGKILL되거나, 적어 둔 것을 되살려 이어 한다.
// 첫 인자는 JSON {dir, home, serverId, start?: {kind, paths, folder?, answers}}
import { createSignLine } from '../../src/main/ssh/connection/signLine'
import { userConnect } from '../../src/main/ssh/pool/userConnect'
import { createTransfers } from '../../src/main/ssh/transfer/transfers'
import { createData } from '../../src/main/store/dataService'
import type { NameAnswer } from '../../src/shared/models/transfer'
import { ok } from '../helpers/files'
import { testCipher } from '../../src/main/store/testCipher'

const { dir, home, serverId, start } = JSON.parse(process.argv[2]!) as { dir: string; home: string; serverId: string; start?: { paths: string[]; folder?: string; answers: NameAnswer[] } }
const data = createData({ dir, home, cipher: testCipher, report: () => {} })
const stepOptions = { log: { record: () => {} }, os: 'mac' as const, home: () => home, agentSocket: () => undefined }
const signLine = createSignLine()
const say = (value: unknown): void => void process.stdout.write(`${JSON.stringify(value)}\n`)
const transfers = createTransfers({
  data,
  dataDir: dir,
  saveMs: 50,
  resumeMin: 1024 * 1024,
  log: { record: () => {} },
  home: () => home,
  connect: (to, signal) => userConnect({ data, stepOptions, signLine, hostKeyPassed: () => {}, looked: () => {} }, to, signal),
  holdAwake: () => () => {},
  reveal: () => {},
  notifyMs: 20,
  changed: (all) => say(all)
})

await transfers.loaded
if (start) {
  const look = ok(await (start.folder === undefined ? transfers.look(serverId, start.paths) : transfers.lookUpload(serverId, start.folder, start.paths)))
  ok(await transfers.start(serverId, look.ticket, start.answers))
} else {
  say({ restored: transfers.list() })
  for (const line of transfers.list()) transfers.resume(line.id)
  const timer = setInterval(async () => {
    if (transfers.list().some(({ state }) => state === 'waiting' || state === 'running')) return
    clearInterval(timer)
    say({ end: transfers.list() })
    transfers.closeAll()
    await transfers.idle()
    process.exit(0)
  }, 50)
}
