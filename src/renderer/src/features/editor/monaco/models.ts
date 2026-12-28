// 문서마다 model 하나. 편집기(CodeView)는 열 때마다 새로 만들고 model은 그대로 둔다
import * as monaco from 'monaco-editor/editor/editor.api.js'
import { editorMarkupLineMaxChars } from '../../../../../shared/config/limits'
import { buffers, dropBuffer } from '../buffers'
import type { Language } from '../describe'

export interface Source {
  /** 다시 읽을 때마다 오른다 */
  revision: number
  text: string
  language: Language
  /** 고친 상태가 바뀔 수 있을 때. key는 그때의 것(이름이 바뀌면 달라진다) */
  onChange: (key: string) => void
}

interface Entry {
  model: monaco.editor.ITextModel
  revision: number
  /** 다시 읽은 글을 넣고 저장된 것으로 친다 */
  replace: (text: string) => void
  /** 줄바꿈이 섞여 있어서 LF로 맞췄다 */
  mixed: boolean
  /** 마지막에 청한 글 종류. 긴 줄 때문에 글자색을 뺀 것과 구별한다 */
  language: Language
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

/** 이 글을 model의 편집 하나로 넣을 수 있다. 줄바꿈의 종류가 달라지면 Monaco가 바꿔 버려서 새로 만들어야 한다 */
const sameEol = (model: monaco.editor.ITextModel, text: string): boolean =>
  model.getEOL() === '\r\n' ? !/(?<!\r)\n|\r(?!\n)/.test(text) : !text.includes('\r')

/** from부터 to까지에 긴 줄이 있으면 html, xml을 글자색 없는 글로 바꾼다. 다시 읽기 전에는 되돌리지 않는다 */
function plainIfLong(model: monaco.editor.ITextModel, from = 1, to = model.getLineCount()): void {
  const language = model.getLanguageId()
  if (language !== 'html' && language !== 'xml') return
  for (let line = from; line <= Math.min(to, model.getLineCount()); line++) {
    if (model.getLineLength(line) > editorMarkupLineMaxChars) return monaco.editor.setModelLanguage(model, 'plaintext')
  }
}

export function modelFor(key: string, { revision, text, language, onChange }: Source): Entry {
  const found = entries.get(key)
  if (found?.revision === revision) {
    // 확장자가 바뀌었다
    if (found.language !== language) {
      found.language = language
      monaco.editor.setModelLanguage(found.model, language)
      plainIfLong(found.model)
    }
    return found
  }
  // 다시 읽은 것은 편집 하나로 넣는다. ⌘Z로 버린 글이 돌아온다(저장 안 됨)
  if (found && !found.mixed && sameEol(found.model, text) && found.model.getLanguageId() === language) {
    found.revision = revision
    found.replace(text)
    return found
  }
  // 그럴 수 없으면 model을 새로 만든다. 실행 취소 기록은 새로 시작한다
  dropBuffer(key)
  const model = monaco.editor.createModel(text, language)
  // 괄호의 색은 설정 파일과 로그에서 뜻이 없다(짝 없는 괄호가 빨갛게 된다). 편집기가 아니라 model의 설정이다
  model.updateOptions({ bracketColorizationOptions: { enabled: false, independentColorPoolPerBracketType: false } })
  const replace = (next: string): void => {
    if (model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true) !== next) {
      model.pushStackElement()
      model.pushEditOperations(null, [{ range: model.getFullModelRange(), text: next }], () => null)
      model.pushStackElement()
    }
    saved = model.getAlternativeVersionId()
    onChange(at)
  }
  let at = key
  const entry: Entry = { model, revision, replace, mixed: settle(model, text), language }
  entries.set(key, entry)
  plainIfLong(model)
  let saved = model.getAlternativeVersionId()
  const changed = model.onDidChangeContent(({ changes }) => {
    // 붙여넣거나 줄을 이어 길어진 것도 본다. 여러 곳이 한 번에 바뀌면 줄 번호가 밀려서 다 본다
    const [only] = changes
    if (changes.length === 1) plainIfLong(model, only!.range.startLineNumber, only!.range.startLineNumber + (only!.text.match(/\n/g)?.length ?? 0))
    else plainIfLong(model)
    onChange(at)
  })
  buffers.set(key, {
    text: () => model.getValue(monaco.editor.EndOfLinePreference.TextDefined, true),
    version: () => model.getAlternativeVersionId(),
    markSaved: (version) => void (saved = version),
    isDirty: () => model.getAlternativeVersionId() !== saved,
    mixed: () => entry.mixed,
    agreeMixed: () => void (entry.mixed = false),
    move: (next) => {
      entries.delete(at)
      at = next
      entries.set(at, entry)
    },
    dispose: () => {
      changed.dispose()
      model.dispose()
      entries.delete(at)
    }
  })
  return entry
}
