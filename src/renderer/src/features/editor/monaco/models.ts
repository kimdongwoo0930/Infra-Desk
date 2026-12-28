// 문서마다 model 하나. 편집기(CodeView)는 열 때마다 새로 만들고 model은 그대로 둔다
import * as monaco from 'monaco-editor/editor/editor.api.js'
import { buffers, dropBuffer } from '../buffers'
import type { Language } from '../describe'

export interface Source {
  /** 다시 읽을 때마다 오른다 */
  revision: number
  text: string
  language: Language
  /** 고친 상태가 바뀔 수 있을 때 */
  onChange: () => void
}

interface Entry {
  model: monaco.editor.ITextModel
  revision: number
  /** 줄바꿈이 섞여 있어서 LF로 맞췄다 */
  mixed: boolean
}

const entries = new Map<string, Entry>()

/** 이 model이 어느 파일인지 */
export function pathOf(model: monaco.editor.ITextModel): string {
  for (const [key, entry] of entries) if (entry.model === model) return key.slice(key.indexOf('\0') + 1)
  return ''
}

/** Monaco는 섞인 줄바꿈을 만들 때 하나로 바꾼다. 그랬으면 LF로 맞춘다 */
function settle(model: monaco.editor.ITextModel, text: string): boolean {
  if (model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true) === text) return false
  model.setEOL(monaco.editor.EndOfLineSequence.LF)
  return true
}

export function modelFor(key: string, { revision, text, language, onChange }: Source): Entry {
  const found = entries.get(key)
  if (found?.revision === revision) return found
  // 다시 읽었으면 model을 새로 만든다. 실행 취소 기록은 새로 시작한다
  dropBuffer(key)
  const model = monaco.editor.createModel(text, language)
  // 괄호의 색은 설정 파일과 로그에서 뜻이 없다(짝 없는 괄호가 빨갛게 된다). 편집기가 아니라 model의 설정이다
  model.updateOptions({ bracketColorizationOptions: { enabled: false, independentColorPoolPerBracketType: false } })
  const entry: Entry = { model, revision, mixed: settle(model, text) }
  entries.set(key, entry)
  let saved = model.getAlternativeVersionId()
  const changed = model.onDidChangeContent(() => onChange())
  buffers.set(key, {
    text: () => model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true),
    version: () => model.getAlternativeVersionId(),
    markSaved: (version) => void (saved = version),
    isDirty: () => model.getAlternativeVersionId() !== saved,
    mixed: () => entry.mixed,
    agreeMixed: () => void (entry.mixed = false),
    dispose: () => {
      changed.dispose()
      model.dispose()
      entries.delete(key)
    }
  })
  return entry
}
