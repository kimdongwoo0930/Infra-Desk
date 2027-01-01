// 상세의 "정보": 목록에서 아는 것만
import type { ReactNode } from 'react'
import type { Container, ContainerUsage } from '../../../../shared/models/containers'
import type { Server } from '../../../../shared/models/server'
import { revealed } from '../../../../shared/rules/text'
import { features } from '../../api'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { clock } from '../../lib/format'
import { openFile } from '../../stores/ui'
import { openable as canShow, showInTree } from './mounts'
import { Outside } from './parts'
import { cpuText, lookOf, memoryText, portsText, portItems, REACH, stateText, tilde } from './rules'

const POLICIES: Record<string, string> = { no: '안 함', always: '늘', 'unless-stopped': '직접 멈추기 전까지', 'on-failure': '오류로 꺼지면' }

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-3 border-t border-line py-2 text-body">
      <dt className="text-ink-muted">{label}</dt>
      <dd className="min-w-0 break-all">{children}</dd>
    </div>
  )
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-4 first:mt-2">
      <h3 className="mb-1 text-small font-semibold text-ink-muted">{title}</h3>
      <dl>{children}</dl>
    </section>
  )
}

const None = () => <span className="text-ink-muted">없음</span>

/** 마운트의 두 줄이 어느 쪽인지 */
const SIDE = 'text-small text-ink-muted'

export function Info({ container, usage, now, stale, server, mac }: { container: Container; usage: ContainerUsage | undefined; now: number; stale: boolean; server: Server; mac: boolean }) {
  const { compose } = container
  const ports = portItems(container.ports)
  // 도는 컨테이너의 끝난 때는 앞의 실행의 것이라 꺼진 것만
  const finished = container.state === 'exited' || container.state === 'dead' ? container.finishedAt : undefined
  // 거르거나 자른 경로는 서버의 파일과 다를 수 있어 열지 않는다
  const openable = features.editor && !container.cut
  return (
    <div className="px-5 pb-6">
      <Block title="실행">
        <Row label="상태">
          <span className={cx(lookOf(container) === 'problem' && !stale && 'text-warning')}>{stateText(container, now)}</span>
        </Row>
        <Row label="시작한 때">{container.startedAt === undefined ? <None /> : clock(container.startedAt)}</Row>
        {finished !== undefined && <Row label="꺼진 때">{`${clock(finished)} · 종료 코드 ${container.exitCode}`}</Row>}
        <Row label="재시작 정책">
          {POLICIES[container.restartPolicy] ?? '모름'}
          <span className="text-small text-ink-muted"> · 지금까지 {container.restarts}번</span>
        </Row>
        <Row label="이미지">
          <span className="font-mono text-small">{revealed(container.image)}</span>
        </Row>
        <Row label="CPU · 메모리">
          <span className="tabular-nums">
            {cpuText(usage)} · {memoryText(usage)}
          </span>
        </Row>
      </Block>
      {compose && (
        <Block title="compose">
          <Row label="파일">
            {compose.configFiles.length === 0 ? (
              <None />
            ) : (
              <ul className="flex flex-col gap-1">
                {compose.configFiles.map((file) => (
                  <li key={file} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 font-mono text-small">{revealed(tilde(file, server.user))}</span>
                    {openable && !compose.inexact && file.startsWith('/') && revealed(file) === file && (
                      <Button size="sm" variant="ghost" onClick={() => void openFile(server.id, file)}>
                        편집기로 열기
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Row>
          <Row label="필요한 서비스">{compose.dependsOn.length === 0 ? <None /> : revealed(compose.dependsOn.map((d) => d.service).join(', '))}</Row>
        </Block>
      )}
      <Block title="마운트">
        {container.manyMounts ? (
          <dd className="border-t border-line py-2 text-body text-ink-muted">마운트가 많아 가져오지 않았어요</dd>
        ) : container.mounts.length === 0 ? (
          <dd className="border-t border-line py-2 text-body text-ink-muted">없음</dd>
        ) : (
          container.mounts.map((mount) => (
            <div key={mount.target} className="grid grid-cols-[52px_minmax(0,1fr)] items-baseline gap-x-2 gap-y-0.5 border-t border-line py-2 text-body">
              <dt className={SIDE}>컨테이너</dt>
              <dd className="min-w-0 font-mono text-small break-all">{revealed(mount.target)}</dd>
              <dt className={SIDE}>서버</dt>
              <dd className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-small text-ink-muted">
                {mount.type === 'tmpfs' ? (
                  <span>메모리(tmpfs)</span>
                ) : features.files && canShow(mount, mac) ? (
                  <button type="button" title="파일에서 보기" onClick={() => void showInTree(server.id, mount.source)} className="min-w-0 cursor-pointer text-left font-mono break-all text-ink underline decoration-line-control underline-offset-2 hover:decoration-ink">
                    {revealed(tilde(mount.source, server.user))}
                  </button>
                ) : (
                  <span className="min-w-0 font-mono break-all">{revealed(mount.source)}</span>
                )}
                {mount.type === 'volume' && mount.name && <span className="break-all">· 볼륨 {revealed(mount.name.length > 32 ? `${mount.name.slice(0, 12)}…` : mount.name)}</span>}
                <span>· {mount.rw ? '읽고 쓰기' : '읽기만'}</span>
              </dd>
            </div>
          ))
        )}
      </Block>
      <Block title="포트와 네트워크">
        <Row label="포트">
          {container.manyPorts ? (
            portsText(container).main
          ) : ports.length === 0 ? (
            <None />
          ) : (
            <ul>
              {ports.map((port) => (
                <li key={port.text + port.reach} className={cx('tabular-nums', port.reach === 'inner' && 'text-ink-muted')}>
                  {port.text} <span className="text-small text-ink-muted">· {port.reach === 'public' && <Outside />}{REACH[port.reach]}</span>
                </li>
              ))}
            </ul>
          )}
        </Row>
        <Row label="네트워크">{container.hostNetwork ? '호스트 네트워크' : container.networks.length === 0 ? <None /> : <span className="font-mono text-small">{revealed(container.networks.join(', '))}</span>}</Row>
      </Block>
    </div>
  )
}
