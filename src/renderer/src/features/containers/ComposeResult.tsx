// 상세 자리의 재배포 결과. 닫기 전까지 남고, 도는 중에 닫아도 계속 간다
import { Mid } from '../../components/ui/Mid'
import { ArrowLeft, Check, CircleAlert, LoaderCircle, TriangleAlert, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ComposeRun, ComposeStatus } from '../../../../shared/models/containers'
import { revealed, revealedLine } from '../../../../shared/rules/text'
import { Button } from '../../components/ui/Button'
import { cx } from '../../components/ui/cx'
import { IconButton } from '../../components/ui/IconButton'
import { dialogOpen } from '../../lib/focus'
import { Command } from './Command'
import { closeResult, resumeRedeploy, runKey, useCompose, verbOf } from './compose'
import { composeDoing, composeDone, composeUnseen, lostShort, lostWords, runTime, tildeAll } from './rules'

const STATUS: Record<ComposeStatus, string> = { running: '하는 중', done: '끝', failed: '안 됐어요', unknown: '' }

const MARKS: Record<ComposeStatus, ReactNode> = {
  running: <LoaderCircle className="text-ink-muted motion-safe:animate-spin" />,
  done: <Check className="text-success" />,
  failed: <CircleAlert className="text-danger" />,
  unknown: <TriangleAlert className="text-warning" />
}

export function ComposeResult({ serverId, project, user, split }: { serverId: string; project: string; user: string; split: boolean }) {
  const run = useCompose((s) => s.runs[runKey(serverId, project)])
  const title = `${revealed(project)} ${verbOf(run?.fresh).name}`
  return (
    <section aria-label={title} className="flex min-w-0 flex-1 flex-col bg-surface pb-[var(--notice-space,0px)]">
      {run && <Shown run={run} title={title} serverId={serverId} user={user} split={split} />}
    </section>
  )
}

function Shown({ run, title, serverId, user, split }: { run: ComposeRun; title: string; serverId: string; user: string; split: boolean }) {
  const [now, setNow] = useState(Date.now)
  const running = run.status === 'running'
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  const output = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const focus = useCompose((s) => s.focus)
  // 누른 버튼과 확인 창이 사라져 포커스를 잃는다. 창이 포커스를 돌려줄 곳을 찾은 뒤에 제목으로
  useEffect(() => {
    if (!focus) return
    const timer = setTimeout(() => {
      if (dialogOpen()) return
      heading.current?.focus()
      useCompose.setState({ focus: false })
    }, 50)
    return () => clearTimeout(timer)
  }, [focus])
  /** 바닥을 보고 있으면 따라간다 */
  const bottom = useRef(true)
  useLayoutEffect(() => {
    if (bottom.current && output.current) output.current.scrollTop = output.current.scrollHeight
  }, [run.lines.length, run.dropped])
  const took = runTime(run.ms ?? Math.max(0, now - run.startedAt), running)
  // 한 일은 끝난 뒤에만 말한다
  const summary = run.status === 'done' ? composeDone(run) : running ? composeDoing(run.services) : ''
  return (
    <>
      <div className={cx('flex min-h-13 flex-none items-center gap-2 border-b border-line py-1.5', split ? 'pr-3 pl-5' : 'px-3')}>
        {!split && (
          <Button size="sm" variant="ghost" icon={<ArrowLeft />} data-detail-focus onClick={() => closeResult(serverId, run)}>
            컨테이너
          </Button>
        )}
        <span aria-hidden="true" className="flex-none [&_svg]:size-4">
          {run.lost ? MARKS.unknown : MARKS[run.status]}
        </span>
        <div className="min-w-0 flex-1">
          <h2 ref={heading} tabIndex={-1} data-result-title title={title} className="flex min-w-0 text-heading">
            <Mid text={revealed(run.project)} />
            <span className="flex-none whitespace-pre"> {verbOf(run.fresh).name}</span>
          </h2>
          <p role="status" className="text-small break-keep text-ink-muted">
            <span className={cx(run.status === 'failed' && 'text-danger', run.status === 'unknown' && 'text-warning')}>{run.status === 'unknown' ? composeUnseen(run).title : run.lost ? lostShort(run.lost) : STATUS[run.status]}</span>
            {summary && ` · ${revealed(summary)}`} · <span className="tabular-nums">{took}</span>
          </p>
        </div>
        {split && <IconButton label="닫기" size="sm" icon={<X />} onClick={() => closeResult(serverId, run)} />}
      </div>
      {run.status === 'unknown' && <p className="flex-none border-b border-line px-5 py-1.5 text-small break-keep text-ink-secondary">{composeUnseen(run).next}</p>}
      {run.lost && (
        <div role="status" className="flex flex-none flex-wrap items-center gap-2 border-b border-line px-5 py-1.5 text-small break-keep text-ink-secondary">
          <span>{lostWords(run.lost)}</span>
          {run.lost !== 'waiting' && (
            <Button size="sm" onClick={() => void resumeRedeploy(serverId, run.project)}>
              결과 보기
            </Button>
          )}
        </div>
      )}
      {run.message && <p className="flex-none border-b border-line px-5 py-1.5 text-small break-keep text-danger">{run.message}</p>}
      {run.exited && <p role="status" className="flex-none border-b border-line px-5 py-1.5 text-small break-keep text-warning">{revealed(run.exited.join(', '))} 서비스가 시작하자마자 꺼졌어요</p>}
      <p className="flex-none border-b border-line bg-surface-sunken px-5 py-2 font-mono text-small text-ink-muted select-text">
        <Command text={revealedLine(tildeAll(run.command, user))} />
      </p>
      <div
        ref={output}
        tabIndex={0}
        aria-label="출력"
        className="min-h-0 flex-1 overflow-auto px-5 py-2 font-mono text-small whitespace-pre-wrap select-text"
        onScroll={(event) => {
          const box = event.currentTarget
          bottom.current = box.scrollHeight - box.scrollTop - box.clientHeight < 8
        }}
      >
        {run.dropped > 0 && <p className="text-ink-muted">앞의 {run.dropped}줄은 지웠어요</p>}
        {run.lines.map((line, i) => (
          <p key={run.dropped + i} className="break-all">
            {line}
          </p>
        ))}
      </div>
    </>
  )
}
