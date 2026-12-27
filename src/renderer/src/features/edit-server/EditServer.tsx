// 서버 편집 탭. 칸은 서버 추가의 직접 입력과 같은 부품이다
import { Check, Lock, Trash2 } from 'lucide-react'
import { useEffect, useRef, type FormEvent } from 'react'
import { features } from '../../api'
import { Button } from '../../components/ui/Button'
import { OffReason } from '../../components/ui/OffReason'
import { Select } from '../../components/ui/Select'
import { Tip } from '../../components/ui/Tip'
import { focusField, mayTakeFocus, useReturnFocus } from '../../lib/focus'
import { osText } from '../../lib/osText'
import { useData } from '../../stores/data'
import { closeTab, useUi } from '../../stores/ui'
import type { Server } from '../../../../shared/models'
import { agentLabel } from '../../../../shared/rules/agentName'
import { shown } from '../../../../shared/rules/text'
import { authLabel } from '../add-server/authLabel'
import { blockedReason } from '../add-server/store'
import { DraftCheck } from '../check/DraftCheck'
import { AuthFields } from '../server-form/AuthFields'
import type { AuthKind } from '../server-form/authKind'
import { BLOCKED_NOTES, ConnectionFields } from '../server-form/ConnectionFields'
import { ChangedNote, Panel } from '../server-form/parts'
import { agentPair, changesOf, draftOf, modeOf, passwordNote, valuesOf, type EditValues } from './diff'
import { backToInput, changeValue, ensureEdit, forgetEditTrust, patchEdit, saveEdit, startEditCheck, trustEdit, useEdit, type Edit } from './store'

const SOURCES = { manual: '직접 입력으로', 'ssh-config': 'ssh config에서', tailscale: 'Tailscale에서' }

const METHODS: Record<AuthKind, string> = { key: '키 파일', agent: 'ssh-agent', password: '비밀번호', 'tailscale-ssh': 'Tailscale SSH' }

export function EditServer({ server }: { server: Server }) {
  const edit = useEdit((s) => s.byServer[server.id])
  const checking = Boolean(edit?.checking)

  // 앱이 되살린 편집 탭은 openEdit을 거치지 않았다
  useEffect(() => ensureEdit(server.id), [server.id])

  // 입력과 확인 화면이 바뀔 때 스크롤은 위에서부터
  useEffect(() => {
    document.querySelector('main')?.scrollTo(0, 0)
  }, [checking])

  return edit ? <Page server={server} edit={edit} /> : null
}

function Page({ server, edit }: { server: Server; edit: Edit }) {
  // 저장, 취소, 삭제로 화면이 사라지면 포커스를 지금 탭으로
  const root = useReturnFocus<HTMLDivElement>()
  return (
    <div ref={root} aria-label="서버 편집" className="mx-auto flex w-full max-w-190 flex-col gap-4 px-10 pt-7 pb-12">
      <header>
        <h1 title={server.name} className="truncate text-title">
          {server.name} 편집
        </h1>
        <p className="text-body text-ink-muted">{SOURCES[server.source]} 추가한 서버</p>
      </header>
      {edit.checking ? <EditCheck server={server} edit={edit} /> : <EditForm server={server} edit={edit} />}
    </div>
  )
}

function EditCheck({ server, edit }: { server: Server; edit: Edit }) {
  const keys = useData((s) => s.keys)
  const groups = useData((s) => s.groups)
  const draft = edit.check?.draft ?? draftOf(server, valuesOf(server, edit.patch, keys[0]?.id))
  const reason = edit.check?.steps.find((s) => s.blocked)?.blocked
  return (
    <DraftCheck
      draft={draft}
      check={edit.check}
      groupName={groups.find((g) => g.id === draft.groupId)?.name}
      authText={authLabel(draft.auth, keys)}
      saving={edit.saving}
      saveError={edit.saveError}
      onBack={(focus) => backToInput(server.id, focus)}
      onTrust={(id) => trustEdit(server.id, id)}
      onCancel={() => forgetEditTrust(server.id)}
      onRetry={() => void startEditCheck(server.id)}
      onSaveAnyway={(id) => void saveEdit(server.id, id)}
      blockedNote={reason && BLOCKED_NOTES[reason]}
    />
  )
}

function EditForm({ server, edit }: { server: Server; edit: Edit }) {
  const id = server.id
  const keys = useData((s) => s.keys)
  const groups = useData((s) => s.groups)
  const servers = useData((s) => s.servers)
  const form = useRef<HTMLFormElement>(null)
  const { errors, focus, grab, failure } = edit
  const values = valuesOf(server, edit.patch, keys[0]?.id)
  const original = valuesOf(server, {}, keys[0]?.id)
  const changes = changesOf(server, values)
  const mode = modeOf(changes)
  const reason = blockedReason(values.host, values.port)
  const pair = agentPair(server.auth)

  // 처음 열었거나 오류가 있거나 확인에서 돌아오면 그 칸으로
  useEffect(() => {
    if (!focus) return
    // 메뉴나 단추가 포커스를 돌려놓은 뒤에. 다른 칸에 적고 있으면 가져오지 않는다
    const timer = window.setTimeout(() => {
      if (grab || mayTakeFocus(form.current)) {
        focusField(form.current?.querySelector(`[data-field=${focus}]`), focus === 'method' ? '[data-state=checked]' : undefined)
      }
      patchEdit(id, { focus: null, grab: false })
    }, 50)
    return () => window.clearTimeout(timer)
  }, [focus, grab, id])

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    if (mode === 'connection') void startEditCheck(id)
    else if (mode === 'simple') void saveEdit(id)
  }

  const originalKey = server.auth.kind === 'key' ? keys.find((k) => k.id === original.keyId) : undefined
  const note = (changed: boolean, from?: keyof EditValues) => <ChangedNote changed={changed} from={from && original[from]} />

  return (
    <form ref={form} onSubmit={submit} noValidate className="flex flex-col gap-4">
      {failure && (
        <p role="status" className="flex items-start gap-2.5 rounded-lg bg-warning-soft px-4 py-3 text-body">
          <Lock aria-hidden="true" className="mt-0.5 size-3.5 flex-none text-warning" />
          <span className="min-w-0 break-words">
            인증 실패로 열었어요. {failure.detail}. {failure.todo}.
          </span>
        </p>
      )}

      <ConnectionFields
        others={servers.filter((s) => s.id !== id)}
        values={values}
        errors={errors}
        onChange={(field, value) => changeValue(id, field, value)}
        group={
          <Select
            label="그룹"
            error={errors.group}
            value={values.groupId}
            onValueChange={(groupId) => changeValue(id, 'groupId', groupId)}
            options={groups.map((g) => ({ value: g.id, label: g.name }))}
          />
        }
        notes={{
          name: note(changes.name, 'name'),
          group: <ChangedNote changed={changes.group} from={groups.find((g) => g.id === server.groupId)?.name} />,
          host: note(changes.host, 'host'),
          port: note(changes.port, 'port'),
          user: note(changes.user, 'user')
        }}
        blocked={
          mode === 'connection' &&
          reason && (
            <p id="blocked-note" className="text-small text-danger">
              {BLOCKED_NOTES[reason]}
            </p>
          )
        }
      />

      <AuthFields
        authKind={values.authKind}
        onAuthKind={(kind) => changeValue(id, 'authKind', kind)}
        keyId={values.keyId}
        onKey={(keyId) => changeValue(id, 'keyId', keyId)}
        password={values.password}
        onPassword={(password) => changeValue(id, 'password', password)}
        errors={errors}
        // 시험용 데이터에서는 보호되지 않는다는 말이 먼저다
        passwordHint={passwordNote(server, values) ?? (window.api.testData ? osText.passwordHint : '비워 두면 확인할 때 물어요')}
        agent={pair && <AgentPair auth={pair} />}
        notes={{
          method: (
            <>
              <ChangedNote changed={changes.method} from={METHODS[server.auth.kind]} />
              {pair && changes.method && <PairDropped />}
            </>
          ),
          key: <ChangedNote changed={changes.key} from={originalKey && `${originalKey.name} (${originalKey.type})`} />,
          password: <ChangedNote changed={changes.password} />
        }}
      />

      <Panel title="위험">
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 basis-60 text-body text-ink-secondary">서버 목록에서 지워요. 서버와 서버의 파일은 그대로예요.</p>
          <Button variant="danger-outline" icon={<Trash2 />} onClick={() => useUi.setState({ removing: id })}>
            목록에서 삭제
          </Button>
        </div>
      </Panel>

      <div className="flex flex-wrap items-center justify-end gap-2">
        {mode === 'connection' && (
          <p id="edit-note" className="mr-auto text-small text-ink-muted">
            저장하면 열려 있는 연결을 닫고 새 정보로 다시 연결해요
          </p>
        )}
        <Button variant="ghost" onClick={() => closeTab(id, 'edit')}>
          취소
        </Button>
        {mode === 'connection' ? (
          <>
            <OffReason reason={reason && BLOCKED_NOTES[reason]}>
              <Button onClick={() => void saveEdit(id)}>확인 없이 저장</Button>
            </OffReason>
            <OffReason reason={features.connectionCheck ? undefined : '연결 확인은 아직 할 수 없어요'}>
              <Button type="submit" variant="primary" icon={<Check />} aria-describedby="edit-note">
                연결 확인 후 저장
              </Button>
            </OffReason>
          </>
        ) : (
          <OffReason reason={mode === 'none' ? '바꾼 것이 없어요' : undefined}>
            <Button type="submit" variant="primary">
              저장
            </Button>
          </OffReason>
        )}
      </div>
    </form>
  )
}

/** agent의 짝은 다른 인증으로 저장하면 남지 않는다 */
function PairDropped() {
  return (
    <Tip text="다시 쓰려면 ssh config에서 다시 가져와야 해요">
      <p tabIndex={0} className="mt-1 w-fit text-small text-warning">
        저장하면 ssh config에서 가져온 agent 설정이 지워져요
      </p>
    </Tip>
  )
}

/** ssh config에서 가져온 agent의 소켓과 공개 키. 여기서는 고치지 않고 이어 쓴다 */
function AgentPair({ auth }: { auth: Extract<Server['auth'], { kind: 'agent' }> }) {
  const rows = [
    ['agent', auth.identityAgent],
    ['공개 키', auth.publicKey]
  ].flatMap(([name, path]) => (path ? [[name!, shown(path)]] : []))
  return (
    <div className="flex flex-col gap-1">
      <p className="text-body text-ink-muted">{agentLabel(auth)}</p>
      {rows.map(([name, path]) => (
        <p key={name} title={path} className="truncate text-small text-ink-muted">
          {name} <code className="text-code">{path}</code>
        </p>
      ))}
    </div>
  )
}
