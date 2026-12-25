// ssh config에서 가져오기
import { Check, RefreshCw } from 'lucide-react'
import { useEffect, type MouseEvent } from 'react'
import type { DraftAuth, SshConfigHost } from '../../../../shared/models'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { cx } from '../../components/ui/cx'
import { EmptyState } from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'
import { Table } from '../../components/ui/Table'
import { closeAddServer } from '../../stores/ui'
import { BatchResult } from './BatchResult'
import { GroupSelect } from './GroupSelect'
import { useGrab } from './useGrab'
import { groupOf, patchSsh, startBatch, useAdd } from './store'

/** 늦게 온 앞의 답을 버린다 */
let request = 0

async function load(): Promise<void> {
  const mine = ++request
  patchSsh({ loading: true })
  const result = await api.importFrom.sshConfig()
  if (mine !== request) return
  if (!result.ok) return patchSsh({ loading: false, hosts: null, error: result.message })
  const hosts = result.value
  const usable = hosts.filter((h) => h.selectable === 'yes').map((h) => h.alias)
  const chosen = useAdd.getState().ssh.selected
  patchSsh({
    loading: false,
    error: null,
    hosts,
    // 처음에는 문제없이 추가할 수 있는 것만, 다시 읽으면 고른 것을 남긴다
    selected: chosen
      ? chosen.filter((alias) => usable.includes(alias))
      : hosts.filter((h) => h.selectable === 'yes' && !h.keyMissing).map((h) => h.alias)
  })
}

function draftAuth(auth: SshConfigHost['auth']): DraftAuth {
  if (auth.kind === 'key') return { kind: 'key-path', path: auth.path }
  if (auth.kind === 'agent') return { kind: 'agent', identityAgent: auth.identityAgent }
  return { kind: 'password', saved: false }
}

const authText = (auth: SshConfigHost['auth']): string =>
  auth.kind === 'key'
    ? `키 · ${auth.path}`
    : auth.kind === 'agent'
      ? `ssh-agent${auth.identityAgent?.includes('1password') ? ' · 1Password' : auth.identityAgent ? ` · ${auth.identityAgent}` : ''}`
      : '비밀번호'

const REASONS = { 'already-added': '이미 추가됨', 'not-a-server': '서버가 아니라서 뺐어요' }

export function SshConfig() {
  const { hosts, error, loading, selected, batch } = useAdd((s) => s.ssh)

  // 탭에 들어올 때와 결과 화면에서 돌아올 때 다시 읽는다
  const inBatch = Boolean(batch)
  useEffect(() => {
    if (!inBatch) void load()
  }, [inBatch])

  useGrab('main [role=checkbox]:not([disabled]), main [data-grab]', Boolean(hosts || error))

  if (batch) return <BatchResult method="ssh" />

  const chosen = (hosts ?? []).filter((h) => h.selectable === 'yes' && selected?.includes(h.alias))
  const importable = (hosts ?? []).some((h) => h.selectable === 'yes')

  const toggle = (alias: string): void =>
    patchSsh({ selected: selected?.includes(alias) ? selected.filter((a) => a !== alias) : [...(selected ?? []), alias] })

  const onRow = (event: MouseEvent, host: SshConfigHost): void => {
    // 체크 상자는 스스로 바뀐다
    if (host.selectable === 'yes' && !(event.target as Element).closest('button, label, input')) toggle(host.alias)
  }

  const start = (): void => {
    if (!chosen.length) return
    const groupId = groupOf(useAdd.getState().groupIds.ssh)
    startBatch(
      'ssh',
      chosen.map((h) => ({
        name: h.alias,
        draft: { name: h.alias, groupId, host: h.host, port: h.port, user: h.user, auth: draftAuth(h.auth), source: 'ssh-config' }
      }))
    )
  }

  if (error) {
    return (
      <div tabIndex={-1} data-grab className="rounded-lg border border-line bg-surface outline-none">
        <EmptyState
          title={error}
          description="~/.ssh/config 파일을 만들거나 직접 입력으로 추가해 주세요"
          action={
            <Button icon={<RefreshCw />} onClick={() => void load()}>
              다시 읽기
            </Button>
          }
        />
      </div>
    )
  }

  if (!hosts) {
    return (
      <div aria-busy="true" aria-label="ssh config 읽는 중" className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4.5">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-7" />
        ))}
      </div>
    )
  }

  return (
    <>
      <section aria-label="~/.ssh/config" className="overflow-hidden rounded-lg border border-line bg-surface">
        <header className="flex items-center gap-3 px-4.5 py-3">
          <p className="min-w-0 flex-1 text-body">
            <code className="text-code">~/.ssh/config</code>에서 {hosts.length}대를 찾았어요 · {chosen.length}대 선택
          </p>
          <Button size="sm" icon={<RefreshCw />} aria-disabled={loading} onClick={() => !loading && void load()}>
            다시 읽기
          </Button>
        </header>
        <div className="border-t border-line">
          <Table
            plain
            label="ssh config의 서버"
            columns={[
              { header: <span className="sr-only">선택</span>, className: 'w-10' },
              { header: '이름 (Host)' },
              { header: '주소' },
              { header: '사용자' },
              { header: '인증' }
            ]}
            rows={hosts.map((host) => {
              const usable = host.selectable === 'yes'
              const cell = (children: React.ReactNode, className?: string) => (
                <div
                  onClick={(event) => onRow(event, host)}
                  className={cx('-my-2 flex min-h-11 flex-col justify-center py-1', usable && 'cursor-pointer', className)}
                >
                  {children}
                </div>
              )
              return {
                id: host.alias,
                disabled: !usable,
                cells: [
                  cell(
                    <Checkbox
                      aria-label={`${host.alias} 선택`}
                      disabled={!usable}
                      checked={usable && Boolean(selected?.includes(host.alias))}
                      onCheckedChange={() => toggle(host.alias)}
                    />
                  ),
                  cell(
                    <>
                      <span title={host.alias} className="max-w-40 truncate font-semibold">
                        {host.alias}
                      </span>
                      {host.selectable !== 'yes' && <span className="text-small">{REASONS[host.selectable]}</span>}
                    </>
                  ),
                  cell(
                    <code title={host.host} className="block max-w-40 truncate text-code">
                      {host.host}
                      {host.port !== 22 && `:${host.port}`}
                    </code>
                  ),
                  cell(
                    <code title={host.user} className="block max-w-24 truncate text-code">
                      {host.user}
                    </code>
                  ),
                  cell(
                    <>
                      <span title={authText(host.auth)} className="max-w-48 truncate text-code">
                        {authText(host.auth)}
                      </span>
                      {host.keyMissing && <span className="text-small text-warning">키 파일이 없어요</span>}
                    </>
                  )
                ]
              }
            })}
          />
        </div>
        <footer className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-4.5 py-3">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="text-label text-ink-secondary">
              넣을 그룹
            </span>
            <GroupSelect method="ssh" label="넣을 그룹" hideLabel className="w-40" />
          </div>
          <p className="min-w-0 flex-1 basis-60 text-small text-ink-muted">
            {importable
              ? '이름, 주소, 사용자, 키, IdentityAgent는 config에 적힌 대로 가져와요. Host * 같은 공통 설정도 반영해요.'
              : '가져올 수 있는 서버가 없어요. ~/.ssh/config에 서버를 더하고 [다시 읽기]를 눌러주세요.'}
          </p>
        </footer>
      </section>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p className="mr-auto text-small text-ink-muted">3대씩 동시에 확인하고, 통과한 서버만 저장해요</p>
        <Button variant="ghost" onClick={closeAddServer}>
          취소
        </Button>
        <Button variant="primary" icon={<Check />} disabled={!chosen.length} onClick={start}>
          선택한 {chosen.length}대 확인 후 추가
        </Button>
      </div>
    </>
  )
}
