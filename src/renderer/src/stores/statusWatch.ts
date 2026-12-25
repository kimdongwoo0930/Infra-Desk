// 서버 상태가 바뀌는 것을 지켜본다. 마지막으로 정해졌던 상태를 기억하고, 바뀌면 알린다
import { createElement } from 'react'
import { Lock, Unplug } from 'lucide-react'
import type { Server, ServerStatus } from '../../../shared/models'
import { clock } from '../lib/format'
import { statusText } from '../lib/status'
import { useData } from './data'
import { closeNotices, notify, shortName } from './notices'

/** "확인 중"을 뺀 마지막 상태. 다시 확인하는 동안 화면이 이것을 계속 보여준다 */
const settled = new Map<string, ServerStatus>()
/** 알림의 기준. Tailscale이 꺼지고 켜지는 것은 띠가 알려서 여기에 남기지 않는다 */
const noted = new Map<string, Mark>()
/** 여러 대를 묶은 알림마다 아직 돌아오지 않은 서버 */
const bundles = new Map<string, Set<string>>()
let bundleCount = 0

type Mark = ServerStatus['kind']

/** 그 서버가 돌아왔거나 없어졌으면 묶은 알림에서 뺀다 */
function leaveBundles(id: string): void {
  for (const [tag, waiting] of bundles) {
    if (waiting.delete(id) && waiting.size === 0) {
      bundles.delete(tag)
      closeNotices(tag)
    }
  }
}

export const settledStatus = (id: string): ServerStatus | undefined => settled.get(id)

interface Change {
  server: Server
  status: Extract<ServerStatus, { kind: 'connected' | 'unreachable' | 'auth-failed' | 'key-changed' }>
}

const AUTH_CHECK = {
  key: '키를',
  agent: 'ssh-agent의 키를',
  password: '비밀번호를',
  'tailscale-ssh': 'Tailscale SSH 설정을'
}

function tell({ server, status }: Change): void {
  const name = shortName(server.name)
  const tag = `server:${server.id}`
  if (status.kind === 'connected') {
    notify({ tag, tone: 'success', title: `${name} 서버에 다시 연결됐어요` })
  } else if (status.kind === 'unreachable') {
    notify({
      tag,
      tone: 'neutral',
      icon: createElement(Unplug),
      title: `${name} 서버가 응답하지 않아요`,
      body: `${clock(status.since)}부터 · 다시 연결되면 알려드릴게요`
    })
  } else if (status.kind === 'key-changed') {
    notify({ tag, tone: 'warning', icon: createElement(Lock), title: `${name} 서버의 호스트 키가 바뀌어서 연결을 막았어요` })
  } else {
    notify({
      tag,
      tone: 'warning',
      icon: createElement(Lock),
      title: `${name} 서버에 로그인하지 못했어요`,
      body: `서버는 켜져 있어요 · ${AUTH_CHECK[server.auth.kind]} 확인해 주세요`
    })
  }
}

/** 한꺼번에 셋 이상 바뀌면 하나로 묶는다 */
const BUNDLE_FROM = 3
/** 거의 같이 온 것은 한꺼번에로 친다 */
const BUNDLE_MS = 300

let pending: Change[] = []

function flush(): void {
  const changes = pending
  pending = []
  if (changes.length < BUNDLE_FROM) return changes.forEach(tell)
  const kinds = changes.map((c) => c.status.kind)
  const tag = `bundle:${++bundleCount}`
  const waiting = changes.filter((c) => c.status.kind !== 'connected').map((c) => c.server.id)
  if (waiting.length > 0) bundles.set(tag, new Set(waiting))
  notify({
    tag,
    tone: kinds.every((k) => k === 'connected') ? 'success' : 'warning',
    title: `서버 ${changes.length}대의 상태가 바뀌었어요`,
    body: [...new Set(kinds)].map((k) => `${statusText[k]} ${kinds.filter((x) => x === k).length}`).join(' · ')
  })
}

/** 그 서버를 두고 앞에 한 말은 이제 맞지 않는다 */
function withdraw(id: string): void {
  closeNotices(`server:${id}`)
  pending = pending.filter((c) => c.server.id !== id)
}

useData.subscribe((data, before) => {
  if (data.statuses === before.statuses && data.servers === before.servers) return
  for (const id of [...settled.keys()]) {
    if (!(id in data.statuses)) {
      settled.delete(id)
      noted.delete(id)
      withdraw(id)
      leaveBundles(id)
      closeNotices(`added:${id}`)
    }
  }
  for (const [id, status] of Object.entries(data.statuses)) {
    if (status.kind === 'checking' || status.kind === 'unknown') continue
    const previous = settled.get(id)
    settled.set(id, status)
    if (previous && previous.kind !== status.kind) {
      withdraw(id)
      if (status.kind === 'connected') leaveBundles(id)
    }
    // 알림은 연결 상태의 것과 지문 바뀜만. 다른 확인 결과는 확인한 화면이 말한다
    if (status.kind !== 'connected' && status.kind !== 'unreachable' && status.kind !== 'auth-failed' && status.kind !== 'key-changed') {
      // 확인을 통과한 뒤에 또 바뀌면 다시 알린다
      if (status.kind === 'verified') noted.delete(id)
      continue
    }
    if (noted.get(id) === status.kind) continue
    const server = data.servers.find((s) => s.id === id)
    // 목록을 아직 못 받았으면 다음에
    if (!server) continue
    const first = !noted.has(id)
    noted.set(id, status.kind)
    // 앱을 켠 뒤 첫 결과는 알리지 않는다. 바뀐 지문은 처음이어도 알린다
    if (first && status.kind !== 'key-changed') continue
    if (pending.length === 0) window.setTimeout(flush, BUNDLE_MS)
    pending = [...pending.filter((c) => c.server.id !== id), { server, status }]
  }
})
