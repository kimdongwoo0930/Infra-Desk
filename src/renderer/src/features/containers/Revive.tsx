// [다시 켜기]: 앱에서 지운 컨테이너와 서버의 compose 파일. 고르면 확인 창을 띄운다
import { ArrowLeft, Ellipsis, LoaderCircle, TriangleAlert } from 'lucide-react'
import { useEffect, useRef, type ReactNode } from 'react'
import type { Server } from '../../../../shared/models'
import type { ContainersView, ImageRow, ReviveFile, ReviveRemoved, ReviveRun } from '../../../../shared/models/containers'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { IconButton } from '../../components/ui/IconButton'
import { Menu } from '../../components/ui/Menu'
import type { MenuEntry } from '../../components/ui/menuEntries'
import { Mid } from '../../components/ui/Mid'
import { Skeleton } from '../../components/ui/Skeleton'
import { Tip } from '../../components/ui/Tip'
import { fileTabsMax } from '../../../../shared/config/limits'
import { notify } from '../../stores/notices'
import { openFile } from '../../stores/ui'
import { bringKey, bringUp, openResult, runKey, useCompose, verbOf } from './compose'
import { listenPulls, loadPulls, pullKey, resumePull, startPull, usePulls } from './pull'
import { closeRevive, findRevive, openForm, reloadRevive, useRevive } from './reviveOpen'
import { RunForm } from './RunForm'
import { lostShort, lostWords, madeAgo, removedWhen, retryFind, reviveRow, tilde, usedByText, staleText, staleTip } from './rules'
import { size } from '../../lib/format'

const ROW = 'grid min-h-12 grid-cols-[minmax(0,1fr)_auto_minmax(72px,auto)_28px] items-center gap-3 border-t border-line py-1 pr-3 pl-4'

interface Props {
  server: Server
  view: ContainersView
  /** 누를 수 없는 까닭 */
  off: string | undefined
}

export function Revive(props: Props) {
  const form = useRevive((s) => s.forms[props.server.id])
  return form ? <RunForm serverId={props.server.id} form={form} off={props.off} containers={props.view.containers ?? []} replaceable={props.view.replaceable ?? []} /> : <List {...props} />
}

function List({ server, view, off }: Props) {
  const images = useRevive((s) => s.images[server.id])
  const reading = Boolean(useRevive((s) => s.reading[server.id]))
  const list = useRevive((s) => s.lists[server.id])
  const searching = Boolean(useRevive((s) => s.searching[server.id]))
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    listenPulls()
    void loadPulls(server.id)
  }, [server.id])
  useEffect(() => {
    // 메뉴가 닫히며 포커스를 돌려줄 곳을 찾은 뒤에
    const timer = setTimeout(() => title.current?.focus(), 50)
    return () => clearTimeout(timer)
  }, [])
  // 컨테이너나 결과가 바뀌면 상태를 다시 받는다. 서버를 다시 찾지는 않는다
  useEffect(() => void reloadRevive(server.id), [server.id, view.containers, view.redeploys])
  // 서버의 주소가 바뀌어 찾은 것을 버렸으면 다시
  useEffect(() => {
    if (list && !list.searched && !searching && !off) void findRevive(server.id)
  }, [list?.searched])

  const cut = useRef(false)
  useEffect(() => {
    const next = retryFind(cut.current, Boolean(off), list?.searched, searching)
    cut.current = next.cut
    if (next.find) void findRevive(server.id)
  }, [off, list?.searched, searching])

  const edit = (path: string): void => {
    if (!openFile(server.id, path)) notify({ tag: 'file-tabs-full', tone: 'warning', title: `파일 탭은 서버마다 ${fileTabsMax}개까지 열 수 있어요` })
  }
  const forget = async (at: number, service?: string): Promise<void> => {
    await api.containers.reviveForget(server.id, at, service)
    await reloadRevive(server.id)
    // 누른 줄이 없어진다
    if (!document.activeElement || document.activeElement === document.body) title.current?.focus()
  }
  const now = Date.now()
  const removed = list?.removed ?? []
  const runs = list?.runs ?? []
  const rows = images?.images ?? []
  const files = list?.files ?? []

  return (
    <section
      aria-label="다시 켜기"
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        closeRevive(server.id)
      }}
    >
      <header className="flex min-h-13 flex-none items-center gap-2.5 border-b border-line px-3 py-2">
        <Button size="sm" variant="ghost" icon={<ArrowLeft />} onClick={() => closeRevive(server.id)}>
          컨테이너
        </Button>
        <h1 ref={title} tabIndex={-1} className="text-heading">다시 켜기</h1>
      </header>
      {/* relative: 읽어 주는 글(sr-only)이 밖의 굴림을 늘리지 않게 */}
      <div className="@container relative flex min-h-0 flex-1 flex-col gap-3 overflow-auto px-5 py-4 pb-[calc(var(--notice-space,0px)+16px)]">
        {removed.length + runs.length > 0 && (
          <Box title="지운 컨테이너" note="앱에서 지운 것">
            {runs.map((row) => (
              <Run key={row.at} server={server} off={off} row={row} now={now} forget={forget} />
            ))}
            {removed.map((row) => (
              <Removed key={`${row.at} ${row.service}`} server={server} view={view} row={row} off={off} now={now} edit={edit} forget={forget} />
            ))}
          </Box>
        )}
        <Box
          title="compose 파일"
          note={searching ? '찾는 중' : '홈 · /opt · /srv에서 찾아요'}
          action={
            <Button size="sm" variant="ghost" disabled={searching || Boolean(off)} icon={searching ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : undefined} onClick={() => void findRevive(server.id)}>
              다시 찾기
            </Button>
          }
        >
          {files.map((row) => (
            <File key={row.at} server={server} view={view} row={row} off={off} edit={edit} forget={forget} />
          ))}
          {searching &&
            (files.length ? [0] : [0, 1, 2]).map((row) => (
              <li key={`ghost ${row}`} aria-hidden="true" className="flex h-12 items-center border-t border-line px-4">
                <Skeleton className="h-3 w-full" />
              </li>
            ))}
          {!searching && list?.searched === 'done' && files.length === 0 && <Line>compose 파일이 없어요</Line>}
          {!searching && list?.searched === 'more' && <Line tip="시간이나 개수에 걸려 다 찾지 못했어요">더 있을 수 있어요</Line>}
          {!searching && list?.searched === 'failed' && <Line>서버에서 찾지 못했어요</Line>}
        </Box>
        <Box title="이미지" note={reading ? '읽는 중' : images?.state === 'ok' || rows.length ? `${rows.length}개` : ''}>
          {rows.map((row) => (
            <Image key={row.at} server={server} off={off} row={row} now={now} />
          ))}
          {reading &&
            rows.length === 0 &&
            [0, 1].map((row) => (
              <li key={`ghost ${row}`} aria-hidden="true" className="flex h-12 items-center border-t border-line px-4">
                <Skeleton className="h-3 w-full" />
              </li>
            ))}
          {!reading && images?.state === 'ok' && rows.length === 0 && images.unnamed === 0 && <Line>이미지가 없어요</Line>}
          {Boolean(images?.unnamed) && <Line>{`이름 없는 이미지 ${images!.unnamed}개`}</Line>}
          {images?.more && <Line tip="개수가 많아 다 읽지 않았어요">더 있을 수 있어요</Line>}
          {!reading && images?.state === 'failed' && <Line>서버에서 읽지 못했어요</Line>}
        </Box>
      </div>
    </section>
  )
}

function Box({ title, note, action, children }: { title: string; note: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex-none overflow-hidden rounded-lg border border-line bg-surface">
      <div className="flex h-11 items-center gap-2.5 pr-3 pl-4">
        <h2 className="flex-none text-body font-bold">{title}</h2>
        <span role="status" className="min-w-0 flex-1 truncate text-small text-ink-muted">
          {note}
        </span>
        {action}
      </div>
      <ul>{children}</ul>
    </section>
  )
}

const Line = ({ tip, children }: { tip?: string; children: string }) => (
  <li className="border-t border-line px-4 py-2.5 text-small text-ink-muted">
    <Tip text={tip}>
      <span tabIndex={tip ? 0 : undefined}>{children}</span>
    </Tip>
  </li>
)

function Label({ name, path, all }: { name: string; path: string; all: string }) {
  return (
    <span className="flex min-w-0 flex-col">
      <Mid title={revealed(name)} text={revealed(name)} className="text-body font-semibold" />
      <Mid title={all} text={path} className="font-mono text-small text-ink-muted" />
    </span>
  )
}

/** [다시 켜기]·[띄우기]: 칸을 연다 */
function Open({ server, off, at, from, name, label }: { server: Server; off: string | undefined; at: number; from: 'removed' | 'image'; name: string; label: string }) {
  const opening = useRevive((s) => Boolean(s.opening[`${server.id}\n${at}`]))
  return (
    <span className="flex justify-end">
      <Tip text={off}>
        <span tabIndex={off ? 0 : undefined} className="flex flex-none">
          <Button size="sm" aria-label={`${revealed(name)} ${label}`} disabled={Boolean(off) || opening} icon={opening ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : undefined} onClick={() => void openForm(server.id, at, from, name)}>
            {label}
          </Button>
        </span>
      </Tip>
    </span>
  )
}

function Run({ server, off, row, now, forget }: { server: Server; off: string | undefined; row: ReviveRun; now: number; forget: (at: number) => Promise<void> }) {
  return (
    <li className={ROW}>
      <Label name={row.name} path={revealed(row.image)} all={revealed(row.image)} />
      <span className="text-small whitespace-nowrap text-ink-secondary">{removedWhen(row.removedAt, now)}</span>
      <Open server={server} off={off} at={row.at} from="removed" name={row.name} label="다시 켜기" />
      <More name={row.name} entries={[item('목록에서 삭제', () => void forget(row.at))]} />
    </li>
  )
}

function Image({ server, off, row, now }: { server: Server; off: string | undefined; row: ImageRow; now: number }) {
  const facts = [size(row.size), row.createdAt !== undefined && madeAgo(row.createdAt, now)].filter(Boolean).join(' · ')
  const used = usedByText(row.usedBy)
  const pull = usePulls((s) => s.runs[pullKey(server.id, row.name)])
  const starting = Boolean(usePulls((s) => s.starting[pullKey(server.id, row.name)]))
  const pulling = starting || pull?.status === 'running'
  return (
    <li className={ROW}>
      <Label name={row.name} path={facts} all={facts} />
      {pulling ? (
        <Tip text={pull?.lost ? lostWords(pull.lost) : pull?.line && revealed(pull.line)}>
          <span tabIndex={0} role="status" className="flex items-center gap-1.5 text-small whitespace-nowrap text-ink-secondary">
            {pull?.lost ? <TriangleAlert aria-hidden="true" className="size-4 text-warning" /> : <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" />}
            {pull?.lost ? lostShort(pull.lost) : '받는 중'}
          </span>
        </Tip>
      ) : row.stale ? (
        <Tip text={revealed(staleTip(row.stale))}>
          <span tabIndex={0} className="max-w-48 truncate text-small text-warning">
            {revealed(staleText(row.stale))}
          </span>
        </Tip>
      ) : (
        <span title={row.usedBy.map(revealed).join('\n') || undefined} className="max-w-48 truncate text-small text-ink-secondary">
          {revealed(used)}
        </span>
      )}
      {pull?.lost && pull.lost !== 'waiting' ? (
        <Button size="sm" onClick={() => void resumePull(server.id, row.name)}>
          결과 보기
        </Button>
      ) : (
        <Open server={server} off={off} at={row.at} from="image" name={row.name} label="띄우기" />
      )}
      <More name={row.name} entries={[{ ...item('새로 받기', () => void startPull(server.id, row.at, row.name)), ...((off || pulling) && { disabled: true, tip: off ?? '받는 중이에요' }) }]} />
    </li>
  )
}

/** 그 줄의 스택에 하는 중인 일이나 닫지 않은 결과, 아니면 버튼 */
function Bring({ server, view, off, at, name, project, label, button = true }: { server: Server; view: ContainersView; off: string | undefined; at: number; name: string; project: string | undefined; label: string; /** 아니면 결과만 */ button?: boolean }) {
  const what = { at, name, ...(project !== undefined && { project }) }
  const working = useCompose((s) => s.working[bringKey(server.id, what)] || (project !== undefined && s.working[runKey(server.id, project)]))
  const run = useCompose((s) => (project === undefined ? undefined : s.runs[runKey(server.id, project)]))
  const status = project !== undefined && view.redeploys && Object.hasOwn(view.redeploys, project) ? view.redeploys[project] : undefined
  if (status === 'running')
    return (
      <Button size="sm" variant="ghost" icon={<LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />} onClick={() => (closeRevive(server.id), openResult(server.id, project!))}>
        {verbOf(run?.fresh).doing}
      </Button>
    )
  return (
    <span className="flex items-center justify-end gap-1.5">
      {status && status !== 'done' && (
        <Button size="sm" variant="ghost" className={status === 'failed' ? 'text-danger' : 'text-warning'} onClick={() => (closeRevive(server.id), openResult(server.id, project!))}>
          결과
        </Button>
      )}
      {button && (
        <Tip text={off}>
          {/* 꺼진 버튼은 말풍선을 못 띄워서 감싼다 */}
          <span tabIndex={off ? 0 : undefined} className="flex flex-none">
            <Button size="sm" disabled={Boolean(off) || Boolean(working)} icon={working ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : undefined} onClick={() => void bringUp(server.id, what, view.containers ?? [])}>
              {label}
            </Button>
          </span>
        </Tip>
      )}
    </span>
  )
}

const More = ({ name, entries }: { name: string; entries: MenuEntry[] }) =>
  entries.length ? <Menu align="end" trigger={<IconButton label={`${revealed(name)} 더 보기`} size="sm" icon={<Ellipsis />} />} entries={entries} /> : <span />

interface RowProps {
  server: Server
  view: ContainersView
  off: string | undefined
  edit: (path: string) => void
  forget: (at: number, service?: string) => Promise<void>
}

const item = (label: string, onSelect: () => void): MenuEntry => ({ type: 'item', label, onSelect })

function Removed({ server, view, off, row, now, edit, forget }: RowProps & { row: ReviveRemoved; now: number }) {
  return (
    <li className={ROW}>
      <Label name={row.name} path={revealed(tilde(row.file, server.user))} all={revealed(row.file)} />
      <span className="text-small whitespace-nowrap text-ink-secondary">{removedWhen(row.removedAt, now)}</span>
      <Bring server={server} view={view} off={off} at={row.at} name={row.project} project={row.project} label="다시 켜기" />
      <More name={row.name} entries={[item('파일 편집', () => edit(row.file)), item('목록에서 삭제', () => void forget(row.at, row.service))]} />
    </li>
  )
}

function File({ server, view, off, row, edit, forget }: RowProps & { row: ReviveFile }) {
  const file = row.files[0]!
  const path = `${revealed(tilde(file, server.user))}${row.files.length > 1 ? ` 외 ${row.files.length - 1}개` : ''}`
  const status = row.project !== undefined && view.redeploys && Object.hasOwn(view.redeploys, row.project) ? view.redeploys[row.project] : undefined
  const { bring, button, redeploy } = reviveRow(row, status)
  return (
    <li className={ROW}>
      <Label name={row.name} path={path} all={row.files.map(revealed).join('\n')} />
      <span className={`text-small whitespace-nowrap tabular-nums ${row.missing ? 'text-warning' : 'text-ink-secondary'}`}>{row.missing ? '파일 없음' : row.total === 0 ? '컨테이너 없음' : `실행 ${row.running} / ${row.total}`}</span>
      {row.missing ? (
        <Button size="sm" variant="ghost" onClick={() => void forget(row.at)}>
          목록에서 삭제
        </Button>
      ) : bring ? (
        <Bring server={server} view={view} off={off} at={row.at} name={row.name} project={row.project} label="띄우기" button={button} />
      ) : (
        <span />
      )}
      <More name={row.name} entries={
          row.missing
            ? []
            : [
                item('파일 편집', () => edit(file)),
                ...(redeploy ? [{ ...item('compose 재배포', () => void bringUp(server.id, { at: row.at, name: row.name, project: row.project! }, view.containers ?? [])), ...(off && { disabled: true, tip: off }) }] : []),
                ...(row.known ? [item('목록에서 삭제', () => void forget(row.at))] : [])
              ]
        } />
    </li>
  )
}
