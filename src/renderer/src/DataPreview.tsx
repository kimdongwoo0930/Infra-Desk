// 가짜 데이터 확인용 임시 화면. 4단계에서 지운다
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type {
  ConnectionCheck,
  DeepPartial,
  Server,
  ServerDraft,
  ServerGroup,
  ServerOverview,
  ServerStatus,
  ServerSummary,
  Settings,
  TailscaleState
} from '../../shared/models'
import { api } from './api'

const statusText: Record<ServerStatus['kind'], string> = {
  checking: '확인 중',
  connected: '연결됨',
  unreachable: '응답 없음',
  'auth-failed': '인증 실패',
  'tailscale-off': 'Tailscale 꺼짐'
}

const checkPresets = [
  { label: '성공', name: 'oci-a1', host: '129.154.52.10', port: 22 },
  { label: '포트 실패', name: 'bad-port', host: '158.180.71.42', port: 2200 },
  { label: '인증 실패', name: 'oci-a2', host: '129.154.60.211', port: 22 },
  { label: '새 호스트 키', name: 'oci-db', host: '158.180.71.42', port: 22 }
]

const toDraft = (p: (typeof checkPresets)[number], groupId: string): ServerDraft => ({
  name: p.name,
  groupId,
  host: p.host,
  port: p.port,
  user: 'ubuntu',
  auth: { kind: 'agent' },
  source: 'manual'
})

// 연달아 눌러도 화면의 예전 값이 아니라 최신 설정에서 계산하도록 차례로 처리한다
let pendingSettings: Promise<unknown> = Promise.resolve()
function changeSettings(patch: (current: Settings) => DeepPartial<Settings>): void {
  pendingSettings = pendingSettings.then(async () =>
    api.settings.update(patch(await api.settings.get()))
  )
}

const GB = 1024 ** 3
const time = (at: number): string => new Date(at).toLocaleTimeString('ko-KR')

export function DataPreview({ settings }: { settings: Settings | null }) {
  const [servers, setServers] = useState<Server[]>([])
  const [groups, setGroups] = useState<ServerGroup[]>([])
  const [statuses, setStatuses] = useState<Record<string, ServerStatus>>({})
  const [summaries, setSummaries] = useState<Record<string, ServerSummary>>({})
  const [tailscale, setTailscale] = useState<TailscaleState | null>(null)
  const [selected, setSelected] = useState('discord-bot')
  const [overview, setOverview] = useState<ServerOverview | null>(null)
  const [others, setOthers] = useState('')
  const [checkId, setCheckId] = useState<string | null>(null)
  const [check, setCheck] = useState<ConnectionCheck | null>(null)
  const [message, setMessage] = useState('')

  useEffect(() => {
    const load = async (): Promise<void> => {
      const [list, groupList, keys, hosts, info] = await Promise.all([
        api.servers.list(),
        api.groups.list(),
        api.keys.list(),
        api.importFrom.sshConfig(),
        api.app.info()
      ])
      setServers(list)
      setGroups(groupList)
      setOthers(
        `키 ${keys.map((k) => k.name).join(', ') || '없음'} · ssh config ${hosts.ok ? hosts.value.length : 0}대 · 버전 ${info.version} · 패치 노트 ${info.releaseNotes.length}개`
      )
    }
    void load()
    const stops = [
      api.servers.changed(() => void load()),
      api.servers.statuses(setStatuses),
      api.overview.summaries(setSummaries),
      api.importFrom.tailscale(setTailscale)
    ]
    return () => stops.forEach((stop) => stop())
  }, [])

  const current = servers.find((s) => s.id === selected) ?? servers[0]

  useEffect(() => {
    setOverview(null)
    if (!current) return
    return api.overview.watch(current.id, setOverview)
  }, [current?.id])

  const [files, setFiles] = useState('')
  const status = current ? statuses[current.id]?.kind : undefined
  useEffect(() => {
    if (!current) return setFiles('')
    const home = current.id === 'mac-mini' ? '/Users/dongwoo' : '/home/ubuntu'
    void api.files.list(current.id, home).then((r) =>
      setFiles(r.ok ? r.value.map((f) => (f.kind === 'dir' ? `${f.name}/` : f.name)).join('  ') : r.message)
    )
  }, [current?.id, status])

  useEffect(() => {
    if (checkId) return api.check.watch(checkId, setCheck)
  }, [checkId])

  const start = async (preset: (typeof checkPresets)[number]): Promise<void> => {
    if (checkId) await api.check.cancel(checkId)
    setCheck(null)
    setMessage('')
    setCheckId(await api.check.start(toDraft(preset, groups[0]?.id ?? '')))
  }

  const save = async (draft: ServerDraft, id?: string): Promise<void> => {
    const result = await api.servers.save(draft, id)
    setMessage(result.ok ? `저장했어요 · ${result.value.name}` : result.message)
  }

  const snapshot = overview?.snapshot

  return (
    <section className="space-y-3">
      <h2 className="text-heading">데이터</h2>

      <Box title={`서버 ${servers.length}대`}>
        {groups.map((group) => (
          <div key={group.id}>
            <div className="text-caption text-ink-muted">{group.name}</div>
            {servers
              .filter((s) => s.groupId === group.id)
              .sort((a, b) => a.order - b.order)
              .map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setSelected(s.id)}
                  aria-pressed={s.id === current?.id}
                  className="flex h-control-sm w-80 items-center justify-between rounded-sm px-2 aria-pressed:bg-surface-selected"
                >
                  <span>{s.name}</span>
                  <span className="text-ink-muted">
                    {statusText[statuses[s.id]?.kind ?? 'checking']}
                    {summaries[s.id] && ` · ${summaries[s.id]?.cpuPercent}%`}
                  </span>
                </button>
              ))}
          </div>
        ))}
        <p className="text-small text-ink-muted">{others}</p>
        <p className="text-small text-ink-muted">
          Tailscale {tailscale?.running ? `켜짐 · 기기 ${tailscale.devices.length}대` : '꺼짐'}
        </p>
      </Box>

      <Box title={current ? `개요 · ${current.name}` : '개요'}>
        {!current && <p>고른 서버가 없어요</p>}
        {current && !snapshot && <p className="text-ink-muted">아직 읽은 값이 없어요</p>}
        {current && snapshot && (
          <>
            <p>
              {snapshot.facts.os} · {snapshot.facts.arch} · {snapshot.facts.cores}코어 · 읽은 시각{' '}
              {time(snapshot.readAt)}
            </p>
            <p>
              CPU {snapshot.cpuPercent}% · 메모리 {(snapshot.memory.used / GB).toFixed(1)} /{' '}
              {snapshot.memory.total / GB} GB · 네트워크 받음{' '}
              {(snapshot.network.rxPerSec / 1024 ** 2).toFixed(1)} MB/s
            </p>
            <p>
              디스크{' '}
              {snapshot.disks.map((d) => `${d.mount} ${Math.round((d.used / d.total) * 100)}%`).join(', ')} ·
              포트 {snapshot.ports.map((p) => p.port).join(', ')} · 컨테이너{' '}
              {snapshot.containers.kind === 'ok'
                ? `${snapshot.containers.items.filter((c) => c.running).length} / ${snapshot.containers.items.length}`
                : 'Docker 없음'}{' '}
              · 기록 {overview?.lastHour.length}개
            </p>
          </>
        )}
        {overview?.attempts.slice(0, 2).map((a) => (
          <p key={a.at} className="text-small text-ink-muted">
            {time(a.at)} {a.text}
          </p>
        ))}
        {current && <p className="text-code">{files}</p>}
        {current && (
          <div className="flex gap-2">
            <Action onClick={() => void api.servers.recheck(current.id)}>다시 확인</Action>
            <Action onClick={() => void api.servers.remove(current.id)}>목록에서 삭제</Action>
          </div>
        )}
      </Box>

      <Box title="연결 확인">
        <div className="flex flex-wrap gap-2">
          {checkPresets.map((p) => (
            <Action key={p.label} onClick={() => void start(p)}>
              {p.label}
            </Action>
          ))}
        </div>
        {check?.steps.map((step) => (
          <p key={step.id}>
            <span className="inline-block w-24 text-code">{step.id}</span>
            <span className="inline-block w-24">{step.state}</span>
            <span className="text-ink-muted">{step.detail}</span>
          </p>
        ))}
        {check && <p>결과: {check.result}</p>}
        <div className="flex gap-2">
          {check?.result === 'needs-trust' && (
            <Action onClick={() => void api.check.trustHostKey(check.id)}>신뢰하고 계속</Action>
          )}
          {check && (check.result === 'ok' || check.result === 'failed') && (
            <Action
              onClick={() => void save(check.draft, check.result === 'ok' ? check.id : undefined)}
            >
              {check.result === 'ok' ? '저장' : '확인 없이 저장'}
            </Action>
          )}
        </div>
        <p>{message}</p>
      </Box>

      <Box title="설정">
        <div className="flex gap-2">
          <Action
            onClick={() =>
              changeSettings((s) => ({ terminal: { fontSizePx: s.terminal.fontSizePx + 1 } }))
            }
          >
            글자 크기 +1
          </Action>
          <Action
            onClick={() => changeSettings((s) => ({ files: { showHidden: !s.files.showHidden } }))}
          >
            숨김 파일 바꾸기
          </Action>
        </div>
        <pre className="whitespace-pre-wrap text-code">
          {settings &&
            Object.entries(settings)
              .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
              .join('\n')}
        </pre>
      </Box>
    </section>
  )
}

function Box({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-2 rounded-lg border border-line bg-surface p-4">
      <h3 className="text-body-strong">{title}</h3>
      {children}
    </div>
  )
}

function Action({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="h-control-sm rounded-sm border border-line-control px-3 text-body-strong"
    >
      {children}
    </button>
  )
}
