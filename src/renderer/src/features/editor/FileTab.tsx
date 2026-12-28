// 파일 탭 하나: 위에 경로, 가운데 편집기, 아래에 파일의 정보. 저장은 아직 없어서 읽기 전용
import { FileX, Info } from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'
import type { OpenedFile, Server } from '../../../../shared/models'
import { fileProgressAfterMs, fileProgressEveryMs } from '../../../../shared/config/limits'
import { NOISY_SHELL } from '../../../../shared/rules/fileMessage'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { Button } from '../../components/ui/Button'
import { EmptyState } from '../../components/ui/EmptyState'
import { Skeleton } from '../../components/ui/Skeleton'
import { statusOf } from '../../lib/status'
import { useData } from '../../stores/data'
import { eolText, LANGUAGES, languageOf, ownerText, sizeText } from './describe'
import type { Position } from './monaco/CodeView'
import { docKey, loadDoc, useDocs } from './store'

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

  // 볼 때 읽는다. 연결되기 전이면 연결된 뒤에. 실패는 스스로 되풀이하지 않는다
  useEffect(() => {
    if (missing && connected) void loadDoc(server.id, path)
  }, [missing, connected, server.id, path])

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-[34px] flex-none items-center gap-2.5 border-b border-line pr-2.5 pl-4">
        <span title={revealed(path)} className="min-w-0 truncate font-mono text-small text-ink-secondary">
          {revealed(path)}
        </span>
        <span className="flex-1" />
        <span className="flex h-5 flex-none items-center rounded-full bg-surface-hover px-2 text-small font-semibold text-ink-secondary">
          읽기 전용
        </span>
      </div>
      {doc?.file ? (
        <Opened key={key} docKey={key} path={path} file={doc.file} />
      ) : doc?.error ? (
        <div role="alert" title={doc.error === NOISY_SHELL.message ? NOISY_SHELL.hint : undefined} className="flex flex-1 items-center justify-center">
          <EmptyState
            icon={<FileX />}
            title={doc.error}
            action={
              // 글자가 아닌 파일은 다시 읽어도 같다
              doc.code === 'not-text' || doc.code === 'not-utf8' ? undefined : (
                <Button size="sm" onClick={() => void loadDoc(server.id, path)}>
                  다시 시도
                </Button>
              )
            }
          />
        </div>
      ) : doc?.loading ? (
        <Loading serverId={server.id} path={path} />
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

function Opened({ docKey: key, path, file }: { docKey: string; path: string; file: OpenedFile }) {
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
