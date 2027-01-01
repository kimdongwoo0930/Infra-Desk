// 터미널 탭 하나: 위 줄(어느 서버의 무엇인지), 터미널, 연결 중·끊김·끝남의 안내
import { revealed } from '../../../../shared/rules/text'
import { CircleAlert, Copy, Unplug } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { InstallResult, Server, ServerStatus, TerminalChannel, TerminalEnd, TerminalMode, TerminalStart, TerminalState } from '../../../../shared/models'
import { DEFAULT_SETTINGS } from '../../../../shared/config/settings'
import { minuteMs } from '../../../../shared/config/time'
import type { TerminalSupport } from '../../api/terminal'
import { Button } from '../../components/ui/Button'
import { Skeleton } from '../../components/ui/Skeleton'
import { StatusDot } from '../../components/ui/StatusDot'
import { Tip } from '../../components/ui/Tip'
import { connectedForTick, fontNoticeMs, tmuxInstallSlowMs } from '../../config/terminal'
import { clock, duration } from '../../lib/format'
import { keyText, osText } from '../../lib/osText'
import { useData } from '../../stores/data'
import { containerGoneExit, containerNoShellExit } from '../../../../shared/config/containers'
import { cx } from '../../components/ui/cx'
import { Mid } from '../../components/ui/Mid'
import { dialogName } from '../../lib/midName'
import { askContainers } from '../sudo/ask'
import { removalKey, useContainersUi } from '../containers/store'
import { closeNotices, notify } from '../../stores/notices'
import { retryTabs, selectServer, setTerminalState, tabNoOf, useUi } from '../../stores/ui'
import { badgeOf } from './badge'
import { channelOf } from './channels'
import { failureOf } from './failure'
import { TerminalView } from './TerminalView'
import { TmuxBand, type BandStep } from './TmuxBand'
import { untypedNotice } from './untyped'

type Phase =
  /** 되살린 탭. [다시 연결]을 누르기 전 */
  | { kind: 'waiting' }
  | { kind: 'opening' }
  | { kind: 'open'; since: number }
  | { kind: 'ended'; end: TerminalEnd }
  | { kind: 'failed'; result: Extract<TerminalStart, { ok: false }> }
  | { kind: 'broken'; message: string }

const stateOf = (phase: Phase): TerminalState => {
  if (phase.kind === 'opening' || phase.kind === 'open') return phase.kind
  if (phase.kind === 'waiting') return 'lost'
  if (phase.kind !== 'ended') return 'failed'
  return phase.end.reason === 'exit' ? 'exited' : 'lost'
}

const DOT: Record<TerminalState, [ServerStatus['kind'], string]> = {
  opening: ['checking', '연결 중'],
  open: ['connected', '연결됨'],
  exited: ['unreachable', '끝남'],
  lost: ['unreachable', '끊김'],
  failed: ['unreachable', '열지 못함']
}

/** 연 때의 사용자와 이름. 서버를 편집해도 열린 터미널에는 그대로다 */
const nameOf = (server: Server): { text: string; host: string } => ({ text: `${server.user}@${server.name}`, host: server.host })

export function TerminalTab({ server, tabId, support, active }: { server: Server; tabId: string; support: TerminalSupport; active: boolean }) {
  /** [다시 연결]마다 하나씩 늘고, 그때마다 같은 통로를 다시 연다 */
  const attempt = useUi((s) => {
    const tab = s.tabs[server.id]?.tabs.find((t) => t.id === tabId)
    return tab?.kind === 'terminal' ? (tab.retry ?? 0) : 0
  })
  const [started] = useState(() => {
    const tab = useUi.getState().tabs[server.id]?.tabs.find((t) => t.id === tabId)
    return tab?.kind === 'terminal' ? tab : undefined
  })
  const waiting = useUi((s) => {
    const tab = s.tabs[server.id]?.tabs.find((t) => t.id === tabId)
    return tab?.kind === 'terminal' && tab.restored?.waiting === true
  })
  /** 이 서버에서 [다시 연결]을 기다리는 탭들. 글로 이어야 바뀔 때만 다시 그린다 */
  const offline = useUi((s) => (s.tabs[server.id]?.tabs ?? []).flatMap((t) => (t.kind === 'terminal' && (t.state === 'lost' || t.state === 'failed') ? [t.id] : [])).join(' '))
  /** 화면이 만들어진 뒤에 받는다. 개발 모드가 부품을 두 번 만들 때 첫 글이 버려지지 않게 */
  const [channel, setChannel] = useState<TerminalChannel | null>(null)
  const [mode, setMode] = useState<TerminalMode>()
  /** tmux 설치 띠의 차례. 셸이 열릴 때마다 처음부터 */
  const [band, setBand] = useState<BandStep>('offer')
  const [fullScreen, setFullScreen] = useState(false)
  const [focusAsked, setFocusAsked] = useState(0)
  /** 서버에 셸이 남는 탭. 열기 전에는 남아 있던 것을 여는 탭만 */
  const tmux = mode ? mode.kind === 'tmux' : Boolean(started?.leftover || started?.tmux)
  const [phase, setPhase] = useState<Phase>({ kind: started?.restored?.waiting ? 'waiting' : 'opening' })
  const [who, setWho] = useState(() => nameOf(server))
  /** 이 셸의 컨테이너를 삭제했으면 다시 열 것이 없다 */
  const boxRemoved = useContainersUi((s) => Boolean(started?.box) && s.removals[removalKey(server.id, started!.box!.id)] === 'done')
  const fontSizePx = useData((s) => s.settings?.terminal.fontSizePx ?? DEFAULT_SETTINGS.terminal.fontSizePx)

  useEffect(() => {
    if (waiting) return
    const from = { tab: tabNoOf(tabId), ...(started?.box && { container: started.box.id }), ...(started?.leftover && { key: started.leftover }), ...(started?.restored && { restored: true }), ...(started?.tail && { tail: started.tail }) }
    setChannel(channelOf(server.id, tabId, () => support.open(server.id, from, Boolean(started?.leftover || started?.tmux))))
    setWho(nameOf(useData.getState().servers.find((s) => s.id === server.id) ?? server))
    // 화면을 만들지 못한 탭은 그 까닭을 둔다
    setPhase((now) => (now.kind === 'broken' ? now : { kind: 'opening' }))
  }, [attempt, waiting])

  const state = stateOf(phase)
  useEffect(() => setTerminalState(server.id, tabId, state, tmux), [server.id, tabId, state, tmux])
  const badge = mode && badgeOf(mode)

  /** 띠나 카드의 단추를 누른 탭에서 바로 칠 수 있게. 누른 단추는 사라져서 포커스가 갈 곳이 없다 */
  const focus = (): void => setFocusAsked((n) => n + 1)
  const reconnect = (tabs: readonly string[]): void => {
    retryTabs(server.id, tabs)
    focus()
  }
  const reopen = (): void => reconnect([tabId])
  const all = offline.includes(' ') && <Button onClick={() => reconnect(offline.split(' '))}>{offline.split(' ').length}개 모두 다시 연결</Button>
  // 설치가 실패해도 main은 알 수 없다. 잠깐 안에 안 생기면 다시 해 볼 수 있게 한다
  useEffect(() => {
    if (band !== 'typed') return
    const timer = window.setTimeout(() => setBand('slow'), tmuxInstallSlowMs)
    return () => window.clearTimeout(timer)
  }, [band])
  // 컨테이너 셸이 비밀번호를 바라면 터미널에 치게 하지 않고 비밀번호 창을 띄운다
  const needsPassword = phase.kind === 'failed' && phase.result.reason === 'password'
  useEffect(() => {
    if (needsPassword) void askContainers(server.id, started?.box && shellAsk(started.box.name)).then((ok) => ok && reopen())
  }, [needsPassword])
  const [dot, dotLabel] = DOT[state]
  const tag = `terminal-paste:${server.id}:${tabId}`
  useEffect(() => () => closeNotices(tag), [tag])

  return (
    <div className="flex h-full flex-col bg-bg">
      <div className="flex h-[34px] flex-none items-center gap-2.5 border-b border-line pr-3 pl-4">
        <StatusDot status={dot} label={dotLabel} />
        <span title={who.host} className={cx('min-w-0 font-mono text-small', started?.box ? 'flex' : 'truncate')}>
          {/* 컨테이너 셸은 어느 컨테이너 안인지가 먼저다 */}
          {started?.box ? (
            <>
              <Mid text={revealed(started.box.name)} />
              <span className="flex-none whitespace-pre"> · {server.name}</span>
            </>
          ) : (
            who.text
          )}
        </span>
        {/* 말풍선은 오른쪽: 위의 탭 이름과 아래의 터미널 첫 줄을 가리지 않는다 */}
        {badge && (
          <Tip text={badge.why} side="right">
            <span tabIndex={0} className="flex-none rounded-full bg-surface-hover px-2 text-label text-ink-secondary">
              {badge.label}
            </span>
          </Tip>
        )}
        <span className="ml-auto flex-none text-small text-ink-muted">
          {phase.kind === 'open' ? <ConnectedFor since={phase.since} /> : dotLabel}
        </span>
      </div>
      {mode?.kind === 'shell' && mode.why === 'missing' && mode.install?.ok && channel && state === 'open' && (
        <TmuxBand
          serverId={server.id}
          install={mode.install}
          step={band}
          fullScreen={fullScreen}
          onStep={setBand}
          onDismiss={focus}
          onInstall={() => {
            void channel.install().then((typed) => {
              if (!typed) return notify({ tone: 'warning', title: '터미널에 입력하지 못했어요' })
              setBand((now) => (now === 'offer' || now === 'slow' ? 'typed' : now))
              focus()
            })
          }}
          onReopen={() => {
            setBand('hidden')
            channel.reopen()
            reopen()
          }}
        />
      )}
      {/* 크기가 바뀌는 사이에 xterm의 스크롤 막대가 앞 크기로 남는다. 넘친 만큼이 바깥의 스크롤 막대가 되지 않게 자른다 */}
      <div className="relative min-h-0 flex-1 overflow-hidden bg-term-bg">
        <TerminalView
          channel={channel}
          attempt={attempt}
          onMode={(next) => {
            setMode(next)
            setBand('offer')
          }}
          onInstall={(result: InstallResult) => setBand((now) => (now === 'hidden' ? now : result))}
          // focus는 이 탭이 보이고 있을 때만 옮긴다. 알림은 다른 탭이나 서버로 간 뒤에도 남는다
          onUntyped={(command) => notify(untypedNotice(`${tag}:untyped`, command, { icon: <Copy />, copy: (text) => window.api.copyText(text), focus }))}
          onFullScreen={setFullScreen}
          focusAsked={focusAsked}
          active={active}
          fontSizePx={fontSizePx}
          dimmed={state === 'lost'}
          onStart={(result) => {
            if (!result.ok) return setPhase({ kind: 'failed', result })
            // 열자마자 끝난 셸은 끝난 것으로 둔다
            setPhase((now) => (now.kind === 'opening' ? { kind: 'open', since: Date.now() } : now))
          }}
          onEnd={(end) => setPhase({ kind: 'ended', end })}
          onRejected={() => notify({ tag, tone: 'warning', title: '너무 길어서 붙여넣지 못했어요' })}
          onBroken={(message) => setPhase({ kind: 'broken', message })}
        />
        {active && <FontNotice size={fontSizePx} />}
        {phase.kind === 'opening' && <Opening />}
        {phase.kind === 'waiting' && (
          <Card
            icon={<Unplug />}
            title={started?.restored?.after === 'reopen' ? '화면을 다시 열어서 연결을 닫아뒀어요' : '앱을 다시 켜서 연결을 닫아뒀어요'}
            lines={[tmux ? '다시 연결하면 하던 화면이 이어져요' : '이전 화면은 이어지지 않아요']}
          >
            {all}
            <Button variant="primary" onClick={reopen}>
              다시 연결
            </Button>
          </Card>
        )}
        {phase.kind === 'ended' && phase.end.reason === 'lost' && (
          <Card
            icon={<Unplug />}
            title="터미널 연결이 끊겼어요"
            lines={[`${clock(phase.end.at)}에 끊겼어요.`, tmux ? '다시 연결하면 하던 화면이 이어져요' : '이전 화면은 이어지지 않아요']}
            note="자동으로 다시 연결하지 않아요"
          >
            {all}
            {!boxRemoved && (
              <Button variant="primary" onClick={reopen}>
                {started?.box ? '다시 열기' : '다시 연결'}
              </Button>
            )}
          </Card>
        )}
        {phase.kind === 'failed' && <Failed server={server} result={phase.result} tmux={tmux} all={all} box={started?.box?.name} removed={boxRemoved} onRetry={reopen} />}
        {phase.kind === 'broken' && <Card icon={<CircleAlert />} title="터미널 화면을 만들지 못했어요" lines={[phase.message]} />}
      </div>
      {phase.kind === 'ended' && phase.end.reason === 'exit' && (
        <div role="status" className="flex flex-none items-center gap-3 border-t border-line py-2 pr-3 pl-4">
          {started?.box && phase.end.code === containerGoneExit ? (
            <span className="text-body">지금은 없는 컨테이너예요</span>
          ) : started?.box && phase.end.code === containerNoShellExit ? (
            <span className="text-body">이 컨테이너에는 셸이 없어요</span>
          ) : (
            <>
              <span className="text-body">셸이 끝났어요</span>
              {!boxRemoved && (
                <Button size="sm" onClick={reopen}>
                  다시 열기
                </Button>
              )}
            </>
          )}
        </div>
      )}
      {support.Debug && channel && <support.Debug channel={channel} />}
    </div>
  )
}

/** 단축키로 글자 크기를 바꾼 직후에만 오른쪽 위에 */
function FontNotice({ size }: { size: number }) {
  const count = useUi((s) => s.fontNotice)
  /** 이 탭을 보기 전의 것은 알리지 않는다 */
  const seen = useRef(count)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (count === seen.current) return
    seen.current = count
    setShown(true)
    const timer = window.setTimeout(() => setShown(false), fontNoticeMs)
    return () => window.clearTimeout(timer)
  }, [count])
  return (
    <div role="status" className="pointer-events-none absolute top-3 right-4 z-10">
      {shown && (
        <div className="flex h-[30px] items-center gap-2.5 rounded-md border border-line bg-surface-hover px-3 text-small text-ink-secondary shadow-pop">
          <span>
            글자 크기 <b className="font-semibold text-ink tabular-nums">{size}</b>
          </span>
          <span className="text-ink-muted">
            모든 터미널 · {keyText('fontReset')} 기본값 {DEFAULT_SETTINGS.terminal.fontSizePx}
          </span>
        </div>
      )}
    </div>
  )
}

function ConnectedFor({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), connectedForTick)
    return () => window.clearInterval(timer)
  }, [since])
  return now - since < minuteMs ? '방금 연결했어요' : `연결 ${duration(now - since)}째`
}

/** 처음이든 다시든 여는 동안. 친 글자는 받지 않는다 */
function Opening() {
  return (
    <div role="status" className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <div className="flex w-60 flex-col items-center gap-2 rounded-lg border border-line bg-surface p-4">
        <Skeleton className="h-2.5 w-full" />
        <Skeleton className="h-2.5 w-3/4" />
        <p className="mt-1 text-small text-ink-muted">연결 중이에요. 열리면 칠 수 있어요</p>
      </div>
    </div>
  )
}

/** 비밀번호 창에 적을, 하려던 일 */
const shellAsk = (name: string) => ({ title: `관리자 권한으로 ${dialogName(name)} 컨테이너의 셸을 열까요?`, button: '관리자 권한으로 셸 열기' })

function Failed({ server, result, tmux, all, box, removed, onRetry }: { server: Server; result: Extract<TerminalStart, { ok: false }>; tmux: boolean; all: ReactNode; box: string | undefined; removed: boolean; onRetry: () => void }) {
  const failure = failureOf(server, result, osText, tmux)
  return (
    <Card icon={<CircleAlert />} title={failure.title} lines={failure.detail ? [failure.detail] : []}>
      {failure.overview && <Button onClick={() => selectServer(server.id, 'overview')}>개요 보기</Button>}
      {all}
      {!removed && !(result.reason === 'box' && result.gone) && (
        <Button variant="primary" onClick={() => void (result.reason === 'password' ? askContainers(server.id, box ? shellAsk(box) : undefined).then((ok) => ok && onRetry()) : onRetry())}>
          {result.reason === 'password' ? '비밀번호 입력' : box ? '다시 열기' : '다시 연결'}
        </Button>
      )}
    </Card>
  )
}

/** 터미널 위에 뜨는 안내 */
function Card({ icon, title, lines, note, children }: { icon: ReactNode; title: string; lines: string[]; note?: string; children?: ReactNode }) {
  return (
    // 마우스는 카드만 받는다. 끊긴 화면의 글도 고르고 내려 볼 수 있게
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-auto p-6">
      <div role="alert" className="pointer-events-auto flex w-100 max-w-full flex-col items-center gap-2.5 rounded-lg border border-line bg-surface p-6 text-center shadow-pop">
        <span aria-hidden="true" className="flex size-10 items-center justify-center rounded-full bg-surface-hover text-ink-secondary [&_svg]:size-4">
          {icon}
        </span>
        <h2 className="mt-1 text-heading break-words">{title}</h2>
        <p className="text-body break-words text-ink-secondary">
          {lines.map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
        </p>
        {children && <div className="mt-1.5 flex flex-wrap justify-center gap-2">{children}</div>}
        {note && <span className="text-small text-ink-muted">{note}</span>}
      </div>
    </div>
  )
}
