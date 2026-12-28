// 편집기. 큰 파일은 읽기만 한다. 글은 model에 있고(models.ts) 탭을 떠나면 편집기만 버린다. setup.ts를 먼저 불러온 뒤에 가져와야 한다(FileTab)
import * as monaco from 'monaco-editor/editor/editor.api.js'
import 'monaco-editor/features/codeEditor/register.js'
import 'monaco-editor/features/codicon/register.js'
import 'monaco-editor/features/find/register.js'
import 'monaco-editor/features/longLinesHelper/register.js'
import 'monaco-editor/features/readOnlyMessage/register.js'
import 'monaco-editor/editor/contrib/suggest/browser/suggestController.js'
import 'monaco-editor/features/unicodeHighlighter/register.js'
import 'monaco-editor/features/wordOperations/register.js'
import './languages'
import './suggest'

import { useEffect, useRef } from 'react'
import { editorColorLineMaxChars, fileOpenSettleMs } from '../../../../../shared/config/limits'
import { useData } from '../../../stores/data'
import type { Language } from '../describe'
import { markOpening, touched, viewStates, keyNow } from '../store'
import { modelFor } from './models'
import { applyTheme } from './theme'

export interface Position {
  /** 큰 파일의 뒷부분에서는 없다 */
  line?: number
  column: number
}

export interface CodeViewProps {
  docKey: string
  label: string
  language: Language
  /** 통째면 tail이 없다 */
  head: string
  tail?: string
  /** 앞부분과 뒷부분 사이에 끼우는 글. 없으면 끼우지 않는다 */
  gap?: string
  /** 다시 읽을 때마다 오른다 */
  revision: number
  /** 다시 읽는 동안은 친 것이 버려지니 막는다 */
  busy: boolean
  onPosition: (position: Position) => void
}

// 앱의 단축키와 겹치는 것(서버 편집 ⌘E, 찾기 ⌘K)은 편집기가 가져가지 않는다
monaco.editor.addKeybindingRules([
  { keybinding: monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyE, command: null },
  { keybinding: monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, command: null }
])

const breaks = (text: string): number => text.match(/\r\n|\r|\n/g)?.length ?? 0

export default function CodeView({ docKey, label, language, head, tail, gap, revision, busy, onPosition }: CodeViewProps) {
  // 저장하면 글이 바뀌어 오지만 그것은 model에 이미 있다. 편집기는 문서와 revision이 바뀔 때만 새로 만든다
  const content = useRef({ label, language, head, tail, gap, busy })
  content.current = { label, language, head, tail, gap, busy }
  const view = useRef<monaco.editor.IStandaloneCodeEditor>(null)
  const host = useRef<HTMLDivElement>(null)
  const report = useRef(onPosition)
  report.current = onPosition
  const theme = useData((s) => s.settings?.general.theme)

  // data-theme을 바꾸는 쪽이 먼저 돌게 한 박자 뒤에
  useEffect(() => {
    const frame = requestAnimationFrame(applyTheme)
    return () => cancelAnimationFrame(frame)
  }, [theme])

  useEffect(() => view.current?.updateOptions({ readOnly: busy || content.current.tail !== undefined }), [busy])

  useEffect(() => {
    applyTheme()
    const { label, language, head, tail, gap, busy } = content.current
    const first = tail === undefined || !head || /[\r\n]$/.test(head) ? head : `${head}\n`
    /** 앞부분의 줄 수. 그 뒤의 줄 번호는 모른다 */
    const headLines = tail ? breaks(first) : Infinity
    // 그리다가 화면이 멈추면 다음에는 이 파일을 저절로 읽지 않는다
    markOpening(docKey, true)
    let settled: ReturnType<typeof setTimeout> | undefined
    const drawn = requestAnimationFrame(() => (settled = setTimeout(() => markOpening(docKey, false), fileOpenSettleMs)))
    const { model } = modelFor(docKey, { revision, text: first + (tail ?? ''), language, onChange: touched })
    const editor = monaco.editor.create(host.current!, {
      model,
      theme: 'infradesk',
      ariaLabel: label,
      readOnly: busy || tail !== undefined,
      // 큰 파일에서 글자를 치면 커서 옆에 잠깐 뜬다
      ...(tail !== undefined && { readOnlyMessage: { value: '큰 파일이라 읽기만 할 수 있어요' } }),
      // editContext를 켜면 한글 조합 중에 다른 곳을 눌렀을 때 글자가 덮일 수 있었다
      editContext: false,
      // 추천 목록은 우리 것(suggest.ts)만. 넣는 것은 Tab뿐이고 Enter와 다른 글자는 그대로 친다
      wordBasedSuggestions: 'off',
      acceptSuggestionOnEnter: 'off',
      acceptSuggestionOnCommitCharacter: false,
      suggestOnTriggerCharacters: false,
      quickSuggestions: { other: true, strings: true, comments: false },
      snippetSuggestions: 'none',
      parameterHints: { enabled: false },
      suggest: { showStatusBar: false, preview: false },
      // 긴 줄은 글자색을 입히지 않는다. 어떤 문법(Markdown)은 긴 줄에서 화면이 멈춘다
      maxTokenizationLineLength: editorColorLineMaxChars,
      automaticLayout: true,
      // 커서 옆에 뜨는 것(읽기 전용 알림, 추천 목록)이 편집기 상자에 잘리지 않게
      fixedOverflowWidgets: true,
      fontFamily: "'JetBrains Mono', monospace",
      fontSize: 13,
      lineHeight: 20,
      padding: { top: 12, bottom: 12 },
      lineNumbers: (line) => (line <= headLines ? String(line) : ''),
      lineNumbersMinChars: 6,
      lineDecorationsWidth: 14,
      glyphMargin: false,
      folding: false,
      minimap: { enabled: false },
      contextmenu: false,
      links: false,
      stickyScroll: { enabled: false },
      scrollBeyondLastLine: false,
      occurrencesHighlight: 'off',
      renderWhitespace: 'none',
      renderControlCharacters: true,
      unusualLineTerminators: 'off',
      // 방향을 뒤집거나 안 보이는 글자만 표시한다. 한글에는 테두리를 치지 않는다
      unicodeHighlight: { ambiguousCharacters: false, nonBasicASCII: false, invisibleCharacters: true }
    })

    if (gap && tail !== undefined) {
      // Monaco가 바깥 요소를 block으로 바꿔서 한 겹 더 둔다
      const band = document.createElement('div')
      const inner = band.appendChild(document.createElement('div'))
      inner.className = 'flex h-full items-center border-y border-line bg-surface-sunken pl-4 font-sans text-small text-ink-muted'
      inner.textContent = gap
      editor.changeViewZones((zones) => void zones.addZone({ afterLineNumber: tail ? headLines : model.getLineCount(), heightInPx: 32, domNode: band }))
    }

    view.current = editor
    // 메뉴의 실행 취소는 입력칸(textarea)의 것이라 글만 되돌리고 편집기의 기록은 모른다. 편집기의 것으로 바꾼다
    const history = (event: Event): void => {
      const { inputType } = event as InputEvent
      if (inputType !== 'historyUndo' && inputType !== 'historyRedo') return
      event.preventDefault()
      editor.trigger('menu', inputType === 'historyUndo' ? 'undo' : 'redo', null)
    }
    const box = host.current!
    box.addEventListener('beforeinput', history, true)
    const saved = viewStates.get(docKey)
    if (saved) {
      editor.restoreViewState(saved.state as monaco.editor.ICodeEditorViewState)
      // 맨 끝을 보고 있었으면(로그) 다시 읽은 뒤에는 새 끝을
      if (saved.revision !== revision && saved.atEnd) editor.revealLine(model.getLineCount(), monaco.editor.ScrollType.Immediate)
    }
    const tell = (): void => {
      const at = editor.getPosition()
      if (at) report.current({ ...(at.lineNumber <= headLines && { line: at.lineNumber }), column: at.column })
    }
    tell()
    const moved = editor.onDidChangeCursorPosition(tell)
    // 한글을 조합하는 동안에는 앞서 뜬 목록도 닫는다. 조합 중인 글자를 덮거나 Tab이 엉뚱한 것을 넣는다
    editor.onDidCompositionStart(() => editor.trigger('ime', 'hideSuggestWidget', null))
    editor.focus()

    return () => {
      const atEnd = editor.getScrollTop() > 0 && editor.getScrollTop() + editor.getLayoutInfo().height >= editor.getScrollHeight() - 2
      viewStates.set(keyNow(docKey), { state: editor.saveViewState(), atEnd, revision })
      box.removeEventListener('beforeinput', history, true)
      moved.dispose()
      cancelAnimationFrame(drawn)
      clearTimeout(settled)
      markOpening(docKey, false)
      editor.dispose()
      view.current = null
    }
  }, [docKey, revision])

  return <div ref={host} className="h-full w-full overflow-hidden" />
}
