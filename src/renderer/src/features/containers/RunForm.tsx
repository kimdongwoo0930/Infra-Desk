// [띄우기]의 칸. 처음 값은 main이 채워 준다. 환경변수의 값은 이 칸을 떠나면 지운다
import { ArrowLeft, LoaderCircle, Plus, TriangleAlert, X } from 'lucide-react'
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from 'react'
import type { Container, RestartChoice, RunMount, RunPort } from '../../../../shared/models/containers'
import { alwaysMasked } from '../../../../shared/rules/env'
import { runLine } from '../../../../shared/rules/runSpec'
import { revealed, revealedLine } from '../../../../shared/rules/text'
import { Button } from '../../components/ui/Button'
import { Checkbox } from '../../components/ui/Checkbox'
import { ConfirmDialog } from '../../components/ui/ConfirmDialog'
import { IconButton } from '../../components/ui/IconButton'
import { PasswordInput } from '../../components/ui/PasswordInput'
import { SegmentedControl } from '../../components/ui/SegmentedControl'
import { Select } from '../../components/ui/Select'
import { TextInput } from '../../components/ui/TextInput'
import { Tip } from '../../components/ui/Tip'
import { useContainersUi, openContainer } from './store'
import { edited, editForm, leaveForm, refuseLines, setPaste, submitForm, type RunForm as Form } from './reviveOpen'
import { loadPulls, pullKey, resumePull, startPull, usePulls } from './pull'
import { envLines, lostWords, mergeEnv, missingText, skippedText } from './rules'

const RESTART: { value: RestartChoice; label: string }[] = [
  { value: 'no', label: '끄면 그대로' },
  { value: 'on-failure', label: '오류일 때' },
  { value: 'unless-stopped', label: '서버가 켜지면 같이 켜기' },
  { value: 'always', label: '늘' }
]

const EVERY = '모든 주소'
const OPEN_TIP = '서버에 공개 주소가 있으면 인터넷에서 접속할 수 있어요.\nufw 같은 방화벽도 지나쳐요'

const ONE_HOST = '127.0.0.1'

/** 네트워크를 고르는 칸의 값: '-'는 기본, 여럿이면 ' '로 잇는다 */
const networkValue = (names: readonly string[]): string => (names.length === 0 ? '-' : names.join(' '))

export function RunForm({ serverId, form, off, containers, replaceable }: { serverId: string; form: Form; off: string | undefined; containers: readonly Container[]; replaceable: readonly string[] }) {
  const { draft, spec, errors, sending } = form
  const [leaving, setLeaving] = useState(false)
  const [bad, setBad] = useState<number[]>([])
  const { paste } = form
  const write = (text: string | null): void => setPaste(serverId, text)
  const title = useRef<HTMLHeadingElement>(null)
  const body = useRef<HTMLDivElement>(null)
  /** 줄을 지우거나 넣은 뒤에 포커스를 줄 것 */
  const focusNext = useRef<string | null>(null)
  useEffect(() => {
    if (!focusNext.current) return
    body.current?.querySelector<HTMLElement>(focusNext.current)?.focus()
    focusNext.current = null
  })
  useEffect(() => {
    void loadPulls(serverId)
    title.current?.focus()
  }, [serverId])
  // 틀린 칸이 있으면 첫 칸으로
  useEffect(() => {
    if (form.tried && Object.keys(errors).length > 0) body.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [form.attempt, sending, Object.keys(errors).join()])

  const back = (): void => (edited(form) ? setLeaving(true) : leaveForm(serverId))
  const shown = (id: string, name: string): void => {
    useContainersUi.setState({ tab: 'logs' })
    openContainer(serverId, { id, name })
  }
  const edit = (change: Parameters<typeof editForm>[1]): void => editForm(serverId, change)
  const port = (i: number, change: Partial<RunPort>): void => edit({ ports: spec.ports.map((one, at) => (at === i ? { ...one, ...change } : one)) })
  const mount = (i: number, change: Partial<RunMount>): void => edit({ mounts: spec.mounts.map((one, at) => (at === i ? { ...one, ...change } : one)) })
  const variable = (i: number, change: { name?: string; value?: string }): void => edit({ env: spec.env.map((one, at) => (at === i ? { ...one, ...change } : one)) })
  const without = <T,>(all: readonly T[], i: number): T[] => all.filter((_, at) => at !== i)
  /** 줄을 빼면 그 자리에 온 다음 줄로, 없으면 [+]로 */
  const remove = <K extends 'ports' | 'mounts' | 'env'>(key: K, row: string, i: number): void => {
    focusNext.current = i < spec[key].length - 1 ? `[data-row="${row}-${i}"] input` : `[data-add="${row}"] button`
    edit({ [key]: without<unknown>(spec[key], i) })
  }
  /** 한 줄 칸에 붙여 넣거나 끌어 놓은 것에 줄바꿈이 있으면: 끝의 것만이면 떼고 넣고, 아니면 넣지 않는다 */
  const oneLine = (i: number, event: { preventDefault(): void; currentTarget: EventTarget }, text: string): void => {
    if (!/[\r\n]/.test(text)) return
    event.preventDefault()
    const line = text.replace(/[\r\n]+$/, '')
    if (/[\r\n]/.test(line)) return refuseLines(serverId, i)
    const input = event.currentTarget as HTMLInputElement
    const value = spec.env[i]!.value
    variable(i, { value: value.slice(0, input.selectionStart ?? value.length) + line + value.slice(input.selectionEnd ?? value.length) })
  }

  const addPasted = (): void => {
    const got = envLines(paste ?? '')
    const merged = mergeEnv(spec.env, got.env)
    const first = merged.findIndex((one) => one.name === got.env[0]?.name)
    focusNext.current = first >= 0 ? `[data-row="env-${first}"] input` : '[data-paste]'
    edit({ env: merged })
    setBad(got.bad)
    write(null)
  }

  /** 기록에 있던 주소는 골라 둘 수 있게 남긴다 */
  const addresses = [...new Set([ONE_HOST, '', ...draft.ports.map((one) => one.ip)])]
  const options = draft.networkOptions ?? []
  const networks = [
    { value: '-', label: '기본' },
    { value: 'host', label: '서버 네트워크 그대로(host)' },
    ...(draft.networks.length > 1 ? [{ value: networkValue(draft.networks), label: draft.networks.join(', ') }] : []),
    ...options.map((name) => ({ value: name, label: name })),
    ...(draft.networks.length === 1 && draft.networks[0] === 'none' ? [{ value: 'none', label: '네트워크 없음' }] : [])
  ]

  const mountNote = (source: string): { text: string; warn?: true } | undefined => {
    const { volumes, folders } = draft.check
    if (Object.hasOwn(volumes, source)) return volumes[source] ? { text: '남아 있는 볼륨이라 데이터가 그대로예요' } : { text: '없는 볼륨이라 빈 것으로 새로 만들어요', warn: true }
    return Object.hasOwn(folders, source) && !folders[source] ? { text: '서버에 없는 폴더예요', warn: true } : undefined
  }

  const notes = [
    draft.missing.length > 0 && `채우지 않는 설정: ${missingText(draft.missing)}`,
    draft.hadCommand && '띄울 때 준 명령이 있었어요. 직접 넣어 주세요',
    draft.envUnknown && (draft.portsUnknown ? '포트와 환경변수는 기억하지 못해요. 직접 넣어 주세요' : '환경변수는 기억하지 못해요'),
    draft.partial && '기억하지 못한 설정이 더 있을 수 있어요'
  ].filter((note): note is string => Boolean(note))

  // 바로 꺼진 것을 그 뒤로 켰으면 보통의 [띄우기]로 돌아간다
  const again = form.crashed !== undefined && replaceable.includes(form.crashed)
  // 적는 대로 지금의 목록과 견준다. 바로 꺼진 우리 것은 지우고 만들어 뺀다
  const others = containers.filter((one) => !again || one.id !== form.crashed)
  const taken = (draft.check.nameTaken && !form.crashed && spec.name === draft.name) || others.some((one) => one.name === spec.name)
  const portUser = ({ host, proto, ip }: RunPort): string | undefined => {
    const wanted = Number(host)
    const every = (at: string): boolean => at === '' || at === '0.0.0.0' || at === '::'
    return wanted
      ? others.find((one) => one.ports.some((p) => p.host && p.proto === proto && wanted >= p.host.port && wanted <= p.host.port + (p.containerTo ?? p.container) - p.container && (every(ip) || every(p.host.ip) || ip === p.host.ip)))?.name
      : undefined
  }
  const label = sending ? '띄우는 중' : again && containers.some((one) => one.id === form.crashed) ? '지우고 다시 띄우기' : '띄우기'
  /** 이미지가 정한 볼륨 자리 */
  const imageVolume = (target: string): boolean => form.from === 'image' && draft.mounts.some((one) => one.target === target && one.source === '')
  const blocked = off ?? (draft.check.imageMissing ? '이미지가 서버에 없어요' : undefined)

  return (
    <section
      aria-label={`${revealed(draft.name)} 띄우기`}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return
        event.preventDefault()
        event.stopPropagation()
        back()
      }}
    >
      <header className="flex min-h-13 flex-none flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-line px-3 py-2">
        <Button size="sm" variant="ghost" icon={<ArrowLeft />} onClick={back}>
          다시 켜기
        </Button>
        <h1 ref={title} tabIndex={-1} className="min-w-0 truncate text-heading">
          {revealed(draft.name)}
        </h1>
        <span className="text-small text-ink-muted">{form.from === 'removed' ? '지울 때의 설정으로 채웠어요' : '이미지의 설정으로 채웠어요'}</span>
      </header>
      {/* relative: 읽어 주는 글(sr-only)이 밖의 굴림을 늘리지 않게 */}
      <div ref={body} className="@container relative min-h-0 flex-1 overflow-auto px-5 py-4">
        <form
          aria-label="띄우기 설정"
          className="flex max-w-3xl flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault()
            // 지우는 것은 단추를 눌러야
            if (!blocked && !again) void submitForm(serverId, shown, false)
          }}
        >
          {/* 보내는 동안에는 고치지 못한다: 이번에 반영되지 않는다 */}
          <fieldset disabled={sending} className="contents">
          {notes.length > 0 && (
            <ul className="flex gap-2 rounded-md bg-warning-soft px-3 py-2 break-words text-ink">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 flex-none text-warning" />
              <li className="min-w-0">{notes.join(' · ')}</li>
            </ul>
          )}

          <Row label="이름">
            <TextInput label="이름" hideLabel mono value={spec.name} onChange={(event) => edit({ name: event.target.value })} error={errors['name']} hint={taken ? <span className="text-warning">같은 이름의 컨테이너가 있어요</span> : undefined} />
          </Row>
          <Row label="이미지">
            <p className="flex min-h-control-md items-center font-mono text-code break-all select-text">{revealed(draft.image)}</p>
            <Pull serverId={serverId} at={draft.at} image={draft.image} missing={Boolean(draft.check.imageMissing)} off={off} />
          </Row>

          <Row label="포트">
            {spec.ports.length > 0 && <Sides className="w-20" />}
            {spec.ports.map((one, i) => {
              const user = portUser(one)
              return (
              <div key={i} data-row={`port-${i}`} className="flex flex-col gap-1">
              <Line error={errors[`port.${i}`]}>
                <TextInput label={`포트 ${i + 1} 서버`} hideLabel mono inputMode="numeric" className="w-20" value={one.host} aria-invalid={errors[`port.${i}`] ? true : undefined} onChange={(event) => port(i, { host: event.target.value })} />
                <span aria-hidden="true" className="text-ink-muted">→</span>
                <TextInput label={`포트 ${i + 1} 컨테이너`} hideLabel mono inputMode="numeric" className="w-20" value={one.container} onChange={(event) => port(i, { container: event.target.value })} />
                <Select label={`포트 ${i + 1} 방식`} hideLabel className="w-20" value={one.proto} onValueChange={(proto) => port(i, { proto: proto as RunPort['proto'] })} options={[{ value: 'tcp', label: 'tcp' }, { value: 'udp', label: 'udp' }]} />
                <Tip text={one.ip === '' ? OPEN_TIP : undefined}>
                  <span className="flex">
                    <SegmentedControl label={`포트 ${i + 1} 여는 주소`} value={one.ip || EVERY} onValueChange={(ip) => port(i, { ip: ip === EVERY ? '' : ip })} options={addresses.map((ip) => ({ value: ip || EVERY, label: ip === ONE_HOST ? '이 서버만' : ip || EVERY }))} />
                  </span>
                </Tip>
                <IconButton label={`포트 ${i + 1} 빼기`} size="sm" icon={<X />} onClick={() => remove('ports', 'port', i)} />
              </Line>
              {one.host === '' ? <p className="text-small text-ink-muted">비우면 열지 않아요</p> : user !== undefined && !errors[`port.${i}`] && <p className="text-small text-warning">서버의 {one.host}번 포트를 {revealed(user)}이(가) 쓰고 있어요</p>}
              </div>
              )
            })}
            <div data-add="port" className="self-start">
              <Add onClick={() => edit({ ports: [...spec.ports, { host: '', container: '', proto: 'tcp', ip: ONE_HOST }] })}>포트</Add>
            </div>
          </Row>

          <Row label="마운트">
            {spec.mounts.length > 0 && (
              <Sides className="min-w-40 flex-1">
                <span className="invisible flex items-center gap-2">
                  <Checkbox label="읽기 전용" checked={false} onCheckedChange={() => {}} />
                  <IconButton label="자리" size="sm" icon={<X />} />
                </span>
              </Sides>
            )}
            {spec.mounts.map((one, i) => {
              const note = mountNote(one.source)
              return (
                <div key={i} data-row={`mount-${i}`} className="flex flex-col gap-1">
                  <Line error={errors[`mount.${i}`]}>
                    <TextInput label={`마운트 ${i + 1} 볼륨이나 경로`} hideLabel mono className="min-w-40 flex-1" placeholder="볼륨 이름이나 /경로" value={one.source} aria-invalid={errors[`mount.${i}`] ? true : undefined} onChange={(event) => mount(i, { source: event.target.value })} />
                    <span aria-hidden="true" className="text-ink-muted">→</span>
                    <TextInput label={`마운트 ${i + 1} 컨테이너 자리`} hideLabel mono className="min-w-40 flex-1" placeholder="/컨테이너 자리" value={one.target} onChange={(event) => mount(i, { target: event.target.value })} />
                    <Checkbox label="읽기 전용" checked={one.readonly} onCheckedChange={(readonly) => mount(i, { readonly })} />
                    <IconButton label={`마운트 ${i + 1} 빼기`} size="sm" icon={<X />} onClick={() => remove('mounts', 'mount', i)} />
                  </Line>
                  {one.source === '' && <p className="text-small text-ink-muted">{imageVolume(one.target) ? '비우면 이름 없는 볼륨이 생겨요' : '비우면 붙이지 않아요'}</p>}
                  {note && <p className={`text-small ${note.warn ? 'text-warning' : 'text-ink-muted'}`}>{note.text}</p>}
                </div>
              )
            })}
            <div data-add="mount" className="self-start">
              <Add onClick={() => edit({ mounts: [...spec.mounts, { source: '', target: '', readonly: false }] })}>마운트</Add>
            </div>
          </Row>

          <Row label="환경변수">
            {(form.pasteWiped || spec.env.some((one) => one.wiped && one.value === '')) && (
              <p role="status" className="text-small text-warning">
                화면이 잠겨서 값을 지웠어요. 다시 넣어 주세요
              </p>
            )}
            {spec.env.map((one, i) => {
              const label = `${one.name || `환경변수 ${i + 1}`} 값`
              const value = { label, hideLabel: true, className: 'min-w-40 flex-[2]', placeholder: '비우면 넣지 않아요', value: one.value, 'aria-invalid': errors[`env.${i}`] ? (true as const) : undefined, onChange: (event: { target: { value: string } }) => variable(i, { value: event.target.value }), onPaste: (event: ClipboardEvent<HTMLInputElement>) => oneLine(i, event, event.clipboardData.getData('text')), onDrop: (event: DragEvent<HTMLInputElement>) => oneLine(i, event, event.dataTransfer.getData('text')) }
              return (
                <div key={i} data-row={`env-${i}`}>
                <Line error={errors[`env.${i}`]}>
                  <TextInput label={`환경변수 ${i + 1} 이름`} hideLabel mono className="min-w-32 flex-1" value={one.name} aria-invalid={errors[`env.${i}`]?.startsWith('이름') ? true : undefined} onChange={(event) => variable(i, { name: event.target.value })} />
                  {alwaysMasked(one.name, '') ? <PasswordInput revealLabel={`${label} 보기`} {...value} /> : <TextInput mono autoComplete="off" {...value} />}
                  <IconButton label={`환경변수 ${i + 1} 빼기`} size="sm" icon={<X />} onClick={() => remove('env', 'env', i)} />
                </Line>
                </div>
              )
            })}
            <div className="flex flex-wrap gap-1.5">
              <div data-add="env">
                <Add onClick={() => edit({ env: [...spec.env, { name: '', value: '' }] })}>변수</Add>
              </div>
              <Button size="sm" variant="ghost" data-paste aria-expanded={paste !== null} onClick={() => (setBad([]), write(paste === null ? '' : null))}>
                여러 줄 붙여넣기
              </Button>
            </div>
            {paste !== null && (
              <div className="flex flex-col items-start gap-1.5">
                <textarea autoFocus aria-label="이름=값 줄" placeholder={'이름=값\n이름=값'} spellCheck={false} autoComplete="off" rows={4} value={paste} onChange={(event) => write(event.target.value)} className="w-full rounded-md border border-line-control bg-surface-input px-2.5 py-2 text-code text-ink placeholder:text-ink-muted focus:border-accent focus:ring-3 focus:ring-accent-soft focus:outline-hidden" />
                <Button size="sm" disabled={!paste.trim()} onClick={addPasted}>
                  넣기
                </Button>
              </div>
            )}
            {bad.length > 0 && <p role="status" className="text-small text-warning">{skippedText(bad)}</p>}
          </Row>

          <Row label="네트워크">
            <Select label="네트워크" hideLabel className="max-w-72" error={errors['network']} value={networkValue(spec.networks)} onValueChange={(next) => edit({ networks: next === '-' ? [] : next.split(' ') })} options={networks} />
          </Row>
          <Row label="재시작">
            <Select label="재시작" hideLabel className="max-w-72" error={errors['restart']} value={spec.restart} onValueChange={(restart) => edit({ restart: restart as RestartChoice })} options={RESTART} />
          </Row>
          <Row label="명령">
            <TextInput label="명령" hideLabel mono placeholder="비워 두면 이미지의 것" value={spec.command} onChange={(event) => edit({ command: event.target.value })} error={errors['command']} />
          </Row>
          <Row label="보낼 명령">
            <p className="rounded-md border border-line bg-surface-sunken px-3 py-2 font-mono text-small break-all text-ink-secondary select-text">{revealedLine(runLine(spec, draft.image))}</p>
          </Row>
          {/* Enter로도 보낸다 */}
          <button type="submit" hidden />
          </fieldset>
        </form>
      </div>
      {/* 알림이 [취소]·[띄우기]를 덮지 않게 그만큼 올린다 */}
      <footer className="flex flex-none flex-wrap items-center justify-end gap-2 border-t border-line px-5 pt-3 pb-[calc(var(--notice-space,0px)+12px)]">
        {again && !sending && (
          <p role="status" className="flex items-center gap-2 text-small text-warning">
            바로 꺼졌어요
            <Button size="sm" onClick={() => shown(form.crashed!, spec.name)}>
              로그 보기
            </Button>
          </p>
        )}
        <p role="alert" className="mr-auto min-w-0 flex-1 basis-60 text-small break-words whitespace-pre-line text-danger">
          {form.message ?? (form.tried && Object.keys(errors).length > 0 ? '빨간 칸을 확인해 주세요' : '')}
        </p>
        <Button onClick={back}>취소</Button>
        <Tip text={blocked}>
          <span tabIndex={blocked ? 0 : undefined} className="flex">
            <Button variant="primary" disabled={Boolean(blocked) || sending} icon={sending ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : undefined} onClick={() => void submitForm(serverId, shown, again)}>
              {label}
            </Button>
          </span>
        </Tip>
      </footer>
      <ConfirmDialog
        open={leaving}
        title="고친 것을 버릴까요?"
        description="칸에 적은 것은 저장하지 않아요"
        cancelLabel="계속 쓰기"
        confirmLabel="버리기"
        onCancel={() => setLeaving(false)}
        onConfirm={() => {
          setLeaving(false)
          leaveForm(serverId)
        }}
      />
    </section>
  )
}

/** 서버에 없는 이미지: [이미지 받기], 받는 중과 마지막 줄 */
function Pull({ serverId, at, image, missing, off }: { serverId: string; at: number; image: string; missing: boolean; off: string | undefined }) {
  const run = usePulls((s) => s.runs[pullKey(serverId, image)])
  const starting = Boolean(usePulls((s) => s.starting[pullKey(serverId, image)]))
  if (run?.status === 'running' || starting)
    return (
      <div role="status" className="flex flex-col items-start gap-1">
        <p className="flex items-center gap-1.5 text-small text-ink-secondary">
          {run?.lost ? <TriangleAlert aria-hidden="true" className="size-4 flex-none text-warning" /> : <LoaderCircle aria-hidden="true" className="size-4 flex-none motion-safe:animate-spin" />}
          {run?.lost ? lostWords(run.lost) : '받는 중'}
        </p>
        {!run?.lost && run?.line && <p className="max-w-full truncate font-mono text-small text-ink-muted">{revealed(run.line)}</p>}
        {run?.lost !== undefined && run.lost !== 'waiting' && (
          <Button size="sm" onClick={() => void resumePull(serverId, image)}>
            결과 보기
          </Button>
        )}
      </div>
    )
  if (!missing) return null
  return (
    <div className="flex flex-col items-start gap-1.5">
      <p className="text-small text-danger">이미지가 서버에 없어요</p>
      {run && run.status !== 'done' && (
        <p role="alert" className="text-small break-words text-danger">
          {revealed(run.message ?? '받지 못했어요')}
        </p>
      )}
      <Button size="sm" disabled={Boolean(off)} onClick={() => void startPull(serverId, at, image)}>
        이미지 받기
      </Button>
    </div>
  )
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div role="group" aria-label={label} className="grid grid-cols-1 gap-1.5 @[560px]:grid-cols-[100px_minmax(0,1fr)] @[560px]:gap-3.5">
    <span aria-hidden="true" className="text-ink-muted @[560px]:leading-8">
      {label}
    </span>
    <div className="flex min-w-0 flex-col gap-2">{children}</div>
  </div>
)

/** 왼쪽이 서버, 오른쪽이 컨테이너. 아래 줄의 칸과 같은 너비. 읽어 주는 글은 칸의 이름에 있다 */
const Sides = ({ className, children }: { className: string; children?: ReactNode }) => (
  <div aria-hidden="true" className="flex items-center gap-2 text-caption text-ink-muted">
    <span className={className}>서버</span>
    <span className="invisible">→</span>
    <span className={className}>컨테이너</span>
    {children}
  </div>
)

const Line = ({ error, children }: { error: string | undefined; children: ReactNode }) => (
  <div className="flex flex-col gap-1">
    <div className="flex flex-wrap items-center gap-2">{children}</div>
    {error && <p className="text-small text-danger">{error}</p>}
  </div>
)

const Add = ({ onClick, children }: { onClick: () => void; children: string }) => (
  <Button size="sm" variant="ghost" className="self-start" icon={<Plus />} onClick={onClick}>
    {children}
  </Button>
)
