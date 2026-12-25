// 서버 상태가 바뀌는 것을 지켜본다. 마지막으로 정해졌던 상태를 기억하고, 바뀌면 알린다
import { createElement } from 'react'
import { Lock, Unplug } from 'lucide-react'
import type { Server, ServerStatus } from '../../../shared/models'
import { clock } from '../lib/format'
import { statusLabel } from '../lib/status'
import { useData } from './data'
import { judge, type Mark, type Seen } from './noticeRules'
import { closeNotices, notify, shortName } from './notices'
import { tabsOf, useUi } from './ui'
import { noticeBundleFrom, noticeBundleMs, savedHushMs } from '../config/notices'

/** "확인 중"을 뺀 마지막 상태. 다시 확인하는 동안 화면이 이것을 계속 보여준다 */
const settled = new Map<string, ServerStatus>()
/** 서버마다 알림의 기준. Tailscale이 꺼지고 켜지는 것은 띠가 알려서 여기에 남기지 않는다 */
const seen = new Map<string, Seen>()
/** 여러 대를 묶은 알림에서 아직 돌아오지 않은 서버. 묶은 알림은 하나만 둔다 */
let bundled = new Set<string>()
const BUNDLE = 'bundle'

/** 그 서버가 돌아왔거나 없어졌으면 묶은 알림에서 뺀다 */
function leaveBundles(id: string): void {
  if (bundled.delete(id) && bundled.size === 0) closeNotices(BUNDLE)
}

export const settledStatus = (id: string): ServerStatus | undefined => settled.get(id)

interface Change {
  server: Server
  status: Extract<ServerStatus, { kind: Mark }>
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
    const changed = status.reason === 'changed-app' || status.reason === 'changed-known'
    notify({
      tag,
      tone: 'warning',
      icon: createElement(Lock),
      title: changed ? `${name} 서버의 호스트 키가 바뀌어서 연결을 막았어요` : `${name} 서버의 연결을 막았어요`,
      ...(!changed && { body: status.detail })
    })
  } else {
    notify({
      tag,
      tone: 'warning',
      icon: createElement(Lock),
      title: `${name} 서버에 로그인하지 못했어요`,
      body: `서버는 켜져 있어요 · ${
        status.kind === 'auth-failed' && status.agentRefused ? '[다시 확인]을 누르고 승인 창에서 허용해 주세요' : `${AUTH_CHECK[server.auth.kind]} 확인해 주세요`
      }`
    })
  }
}

let pending: Change[] = []

/** 방금 저장한 서버. 저장 알림 하나만 보이게 한다 */
const hushed = new Set<string>()
export function hushConnected(id: string): void {
  hushed.add(id)
  window.setTimeout(() => hushed.delete(id), savedHushMs)
}

/** 그 서버의 개요가 지금 떠 있는지 */
function viewing(id: string): boolean {
  const { view, tabs } = useUi.getState()
  return view.kind === 'server' && view.serverId === id && tabsOf(tabs, id).activeId === 'overview'
}

/** 바뀐 키는 그 개요가 화면에서 말한다. 알림이 [다시 확인]을 덮지 않게 */
const saidOnScreen = (id: string, kind: ServerStatus['kind']): boolean => kind === 'key-changed' && viewing(id)

function flush(): void {
  const changes = pending.filter((c) => !saidOnScreen(c.server.id, c.status.kind) && !(c.status.kind === 'connected' && hushed.has(c.server.id)))
  for (const c of pending) if (!changes.includes(c)) closeNotices(`server:${c.server.id}`)
  pending = []
  if (changes.length < noticeBundleFrom) return changes.forEach(tell)
  const kinds = changes.map((c) => c.status.kind)
  const labels = changes.map((c) => statusLabel(c.status.kind, c.status))
  for (const c of changes) closeNotices(`server:${c.server.id}`)
  bundled = new Set(changes.filter((c) => c.status.kind !== 'connected').map((c) => c.server.id))
  notify({
    tag: BUNDLE,
    tone: kinds.every((k) => k === 'connected') ? 'success' : 'warning',
    title: `서버 ${changes.length}대의 상태가 바뀌었어요`,
    body: [...new Set(labels)].map((label) => `${label} ${labels.filter((x) => x === label).length}`).join(' · ')
  })
}

/** 그 서버를 두고 앞에 한 말은 이제 맞지 않는다 */
function withdraw(id: string): void {
  closeNotices(`server:${id}`)
  pending = pending.filter((c) => c.server.id !== id)
}

// 개요를 열면 그 서버의 바뀐 키 알림을 닫는다
useUi.subscribe(() => {
  for (const [id, status] of settled) {
    if (!saidOnScreen(id, status.kind)) continue
    closeNotices(`server:${id}`)
    leaveBundles(id)
  }
})

useData.subscribe((data, before) => {
  if (data.statuses === before.statuses && data.servers === before.servers) return
  for (const id of [...settled.keys()]) {
    if (!(id in data.statuses)) {
      settled.delete(id)
      seen.delete(id)
      withdraw(id)
      leaveBundles(id)
      closeNotices(`added:${id}`)
    }
  }
  for (const [id, status] of Object.entries(data.statuses)) {
    if (status.kind === 'checking' || status.kind === 'unknown') continue
    const previous = settled.get(id)
    settled.set(id, status)
    const changed = previous !== undefined && previous.kind !== status.kind
    const server = data.servers.find((s) => s.id === id)
    // 목록을 아직 못 받았으면 알림의 기준은 다음에
    const verdict = server ? judge(seen.get(id) ?? {}, status) : undefined
    if (verdict) seen.set(id, verdict.seen)
    if (status.kind === 'connected') leaveBundles(id)
    if (!server || !verdict?.tell) {
      // 앞에 한 말이 맞지 않게 됐다. 새로 알릴 때는 그 자리의 것을 바꾼다
      if (changed && !verdict?.holds) withdraw(id)
      continue
    }
    if (pending.length === 0) window.setTimeout(flush, noticeBundleMs)
    pending = [...pending.filter((c) => c.server.id !== id), { server, status: status as Change['status'] }]
  }
})
