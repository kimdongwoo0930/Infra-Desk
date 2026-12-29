// 파일 탭 하나: 위에 경로와 저장, 가운데 편집기, 아래에 파일의 정보. 큰 파일은 읽기만
import { FileX, Info, Lock, RefreshCw, Terminal } from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'
import type { OpenedFile, Server } from '../../../../shared/models'
import { fileProgressAfterMs, fileProgressEveryMs } from '../../../../shared/config/limits'
import { NOISY_SHELL } from '../../../../shared/rules/fileMessage'
import { runsWhenTyped } from '../../../../shared/rules/path'
import { revealed } from '../../../../shared/rules/text'
import { api, features } from '../../api'
import { Button } from '../../components/ui/Button'
import { OffReason } from '../../components/ui/OffReason'
import { EmptyState } from '../../components/ui/EmptyState'
import { Tip } from '../../components/ui/Tip'
import { AdminAction } from '../sudo/AdminAction'
import { Skeleton } from '../../components/ui/Skeleton'
import { keyText } from '../../lib/osText'
import { statusOf, terminalOffReason } from '../../lib/status'
import { useData } from '../../stores/data'
import { openTab } from '../../stores/ui'
import { download } from '../transfer/store'
import { eolText, LANGUAGES, languageOf, ownerText, sizeText } from './describe'
import type { Position } from './monaco/CodeView'
import { checkDoc, NOT_CONNECTED, reloadWithAsk, saveDoc } from './save'
import { docKey, loadDoc, openHeld, useDocs, useHeld, type Doc } from './store'

/**
 * 편집기는 크다. 처음 파일을 열 때 불러온다.
 * setup은 Monaco의 모듈이 돌기 전에 끝나야 해서 따로 먼저 불러온다. 한 묶음에 두면 빌드가 뒤에 놓는다
 */
const CodeView = lazy(async () => {
  await import('./monaco/setup')
  return import('./monaco/CodeView')
})

export function FileTab({ server, path }: { server: Server; path: string }) {
  const key = docKey(server.id, path)
  const doc = useDocs((s) => s.docs[key])
  const status = useData((s) => statusOf(s.statuses, server.id))
  const connected = status === 'connected'
  const missing = doc === undefined
  const held = useHeld((s) => s.held.includes(key))

  // 볼 때 읽는다. 연결되기 전이면 연결된 뒤에. 실패는 스스로 되풀이하지 않는다
  useEffect(() => {
    if (missing && connected && !held) void loadDoc(server.id, path)
  }, [missing, connected, held, server.id, path])

  // 탭이나 앱으로 돌아올 때 서버의 파일이 바뀌었는지 가볍게 본다
  const loaded = doc?.file !== undefined
  useEffect(() => {
    if (!loaded || !connected) return
    const check = (): void => void checkDoc(server.id, path)
    check()
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [loaded, connected, server.id, path])

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Header serverId={server.id} path={path} doc={doc} connected={connected} />
      {doc?.stale && (
        <div role="status" className="flex flex-none items-center gap-3 border-b border-line bg-surface px-4 py-2">
          <Info className="size-3.5 flex-none text-warning" />
          <span className="min-w-0 truncate">{doc.stale === 'changed' ? '서버에서 파일이 바뀌었어요' : '서버에서 파일이 없어졌어요'}</span>
          {doc.stale === 'changed' && (
            <OffReason reason={connected ? undefined : '서버에 연결되면 읽을 수 있어요'}>
              <Button size="sm" onClick={() => void reloadWithAsk(server.id, path)}>
                다시 읽기
              </Button>
            </OffReason>
          )}
        </div>
      )}
      {doc?.file ? (
        <Opened key={key} serverId={server.id} connected={connected} docKey={key} path={path} file={doc.file} revision={doc.revision ?? 0} busy={Boolean(doc.reloading)} />
      ) : doc?.error ? (
        <div role="alert" title={doc.error === NOISY_SHELL.message ? NOISY_SHELL.hint : undefined} className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={<FileX />}
            title={doc.error}
            action={
              // 글자가 아닌 파일은 다시 읽어도 같다
              doc.code === 'not-text' || doc.code === 'not-utf8' ? undefined : doc.code === 'need-admin' || doc.code === 'mac-protected' ? (
                <AdminAction serverId={server.id} path={path} code={doc.code} />
              ) : (
                <Button size="sm" onClick={() => void loadDoc(server.id, path)}>
                  다시 시도
                </Button>
              )
            }
          />
        </div>
      ) : doc?.loading ? (
        <Loading serverId={server.id} path={path} />
      ) : held ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={<FileX />}
            title="파일을 여는 중에 화면이 멈췄을 수 있어요"
            action={
              <Button size="sm" onClick={() => openHeld(key)}>
                파일 열기
              </Button>
            }
          />
        </div>
      ) : connected || status === 'checking' ? (
        <Ghost />
      ) : (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState icon={<FileX />} title="서버에 연결되면 파일을 볼 수 있어요" />
        </div>
      )}
    </div>
  )
}

function Header({ serverId, path, doc, connected }: { serverId: string; path: string; doc: Doc | undefined; connected: boolean }) {
  const file = doc?.file
  const whole = file?.content.kind === 'whole'
  return (
    <div className="flex h-[34px] flex-none items-center gap-2.5 border-b border-line pr-2.5 pl-4">
      <span title={revealed(path)} className="min-w-0 overflow-hidden font-mono text-small text-ellipsis whitespace-pre text-ink-secondary">
        {revealed(path)}
      </span>
      {file?.admin && (
        <Tip text="관리자 권한으로 보고 있어요">
          <span tabIndex={0} className="flex flex-none items-center gap-1 text-small text-ink-muted">
            <Lock aria-hidden="true" className="size-3.5" />
            관리자 권한
          </span>
        </Tip>
      )}
      {file?.realPath && (
        <span title={revealed(file.realPath)} className="min-w-0 overflow-hidden font-mono text-small text-ellipsis whitespace-pre text-ink-muted">
          → {revealed(file.realPath)}
        </span>
      )}
      <span className="flex-1" />
      {file && !whole && (
        <span className="flex h-5 flex-none items-center rounded-full bg-surface-hover px-2 text-small font-semibold text-ink-secondary">
          읽기 전용
        </span>
      )}
      {(doc?.saving || doc?.dirty) && (
        <span role="status" className="flex flex-none items-center gap-1.5 text-small text-ink-secondary">
          {!doc.saving && <span aria-hidden="true" className="size-[7px] rounded-full bg-ink" />}
          {doc.saving ? '저장 중' : '저장 안 됨'}
        </span>
      )}
      {file && (
        <OffReason reason={connected ? undefined : '서버에 연결되면 읽을 수 있어요'}>
          <Button
            size="sm"
            variant="ghost"
            square
            icon={<RefreshCw />}
            aria-label="다시 읽기"
            title="다시 읽기"
            disabled={doc.reloading || doc.saving}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void reloadWithAsk(serverId, path)}
          />
        </OffReason>
      )}
      {whole && (
        <>
          <OffReason reason={connected ? undefined : NOT_CONNECTED}>
            <Button
              size="sm"
              variant="primary"
              disabled={connected && !doc?.dirty}
              // 편집기의 포커스와 조합 중인 글자를 그대로 둔다
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void saveDoc(serverId, path)}
            >
              저장
            </Button>
          </OffReason>
          <span className="flex-none font-mono text-small text-ink-muted">{keyText('save')}</span>
        </>
      )}
    </div>
  )
}

function Opened({ serverId, connected, docKey: key, path, file, revision, busy }: { serverId: string; connected: boolean; docKey: string; path: string; file: OpenedFile; revision: number; busy: boolean }) {
  const [position, setPosition] = useState<Position>({ line: 1, column: 1 })
  const editMax = useData((s) => s.settings?.files.editMaxMB ?? 10)
  const { content } = file
  const head = content.kind === 'whole' ? content.text : content.head
  const tail = content.kind === 'ends' ? content.tail : undefined
  const skipped = content.kind === 'ends' ? content.skipped : 0
  const language = languageOf(path, head.slice(0, 200).split('\n')[0])
  const owner = ownerText(file)

  return (
    <>
      {content.kind === 'ends' && (
        <div role="status" className="flex flex-none items-center gap-3.5 border-b border-line bg-surface px-4 py-2.5">
          <span className="flex size-7 flex-none items-center justify-center rounded-full bg-surface-hover text-ink-secondary">
            <Info className="size-3.5" />
          </span>
          <div className="min-w-0">
            <p className="font-semibold">
              {editMax}MB가 넘는 파일이라 {skipped > 0 ? '앞뒤 일부만' : '앞부분만'} 보여줘요
            </p>
            <p className="text-small text-ink-muted">찾기도 불러온 {skipped > 0 ? '앞뒤' : '부분'}에서만 돼요</p>
          </div>
          <div className="ml-auto flex flex-none gap-2">
            {features.transfer && (
              <OffReason reason={connected ? undefined : NOT_CONNECTED}>
                <Button size="sm" disabled={!connected} onClick={() => void download(serverId, [path])}>
                  다운로드
                </Button>
              </OffReason>
            )}
            {features.terminal && <TailButton serverId={serverId} path={path} admin={Boolean(file.admin)} />}
          </div>
        </div>
      )}
      <div className="min-h-0 flex-1">
        <Suspense fallback={<Ghost />}>
          <CodeView
            docKey={key}
            label={revealed(path)}
            language={language}
            head={head}
            tail={tail}
            gap={skipped > 0 ? `가운데 ${sizeText(skipped)}는 불러오지 않았어요` : undefined}
            revision={revision}
            busy={busy}
            onPosition={setPosition}
          />
        </Suspense>
      </div>
      <div className="flex h-6 flex-none items-center gap-3.5 overflow-hidden border-t border-line px-4 text-small whitespace-nowrap text-ink-muted">
        <span>{LANGUAGES[language]}</span>
        <span>{file.bom ? 'UTF-8(BOM)' : 'UTF-8'}</span>
        <span>{eolText(file.eol)}</span>
        <span>{position.line === undefined ? `뒷부분, 칸 ${position.column}` : `줄 ${position.line}, 칸 ${position.column}`}</span>
        <span>{sizeText(file.size)}</span>
        {owner && <span>{owner}</span>}
      </div>
    </>
  )
}

/** 새 터미널 탭에 tail -f를 넣는다. Enter는 사용자가 누른다 */
function TailButton({ serverId, path, admin }: { serverId: string; path: string; admin: boolean }) {
  const status = useData((s) => statusOf(s.statuses, serverId))
  const reason = runsWhenTyped(path) ? '경로에 줄바꿈이나 제어 문자가 있어서 터미널에 넣을 수 없어요' : terminalOffReason(status)
  return (
    <OffReason reason={reason}>
      <Button size="sm" variant="ghost" icon={<Terminal />} disabled={reason !== undefined} onClick={() => openTab(serverId, 'terminal', undefined, { path, admin })}>
        터미널에서 tail -f
      </Button>
    </OffReason>
  )
}

/** 읽는 중. 오래 걸리면 받은 양을 보인다 */
function Loading({ serverId, path }: { serverId: string; path: string }) {
  const [progress, setProgress] = useState<{ got: number; total: number } | null>(null)
  useEffect(() => {
    let gone = false
    let timer: ReturnType<typeof setTimeout>
    const ask = async (): Promise<void> => {
      const now = await api.files.progress(serverId, path).catch(() => null)
      if (gone) return
      setProgress(now)
      timer = setTimeout(() => void ask(), fileProgressEveryMs)
    }
    timer = setTimeout(() => void ask(), fileProgressAfterMs)
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [serverId, path])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {progress && progress.total > 0 && (
        <p role="status" className="px-4 pt-4 text-small text-ink-muted tabular-nums">
          {sizeText(progress.total)} 중 {sizeText(progress.got)}
        </p>
      )}
      <Ghost />
    </div>
  )
}

const widths = ['w-40', 'w-64', 'w-52', 'w-30', 'w-72', 'w-24', 'w-56']

function Ghost() {
  return (
    <div aria-busy="true" aria-label="불러오는 중" className="flex-1 space-y-3 p-4">
      {widths.map((width) => (
        <Skeleton key={width} className={`h-3 ${width}`} />
      ))}
    </div>
  )
}
