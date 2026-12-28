// 읽기 전용 Monaco. setup.ts를 먼저 불러온 뒤에 가져와야 한다(FileTab)
import * as monaco from 'monaco-editor/editor/editor.api.js'
import 'monaco-editor/features/codeEditor/register.js'
import 'monaco-editor/features/codicon/register.js'
import 'monaco-editor/features/find/register.js'
import 'monaco-editor/features/longLinesHelper/register.js'
import 'monaco-editor/features/readOnlyMessage/register.js'
import 'monaco-editor/features/unicodeHighlighter/register.js'
import 'monaco-editor/features/wordOperations/register.js'
import './languages'

import { useEffect, useRef } from 'react'
import { useData } from '../../../stores/data'
import type { Language } from '../describe'
import { viewStates } from '../store'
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
  onPosition: (position: Position) => void
}

// 앱의 단축키와 겹치는 것(서버 편집 ⌘E, 찾기 ⌘K)은 편집기가 가져가지 않는다
monaco.editor.addKeybindingRules([
  { keybinding: monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyE, command: null },
  { keybinding: monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK, command: null }
])

const breaks = (text: string): number => text.match(/\r\n|\r|\n/g)?.length ?? 0

export default function CodeView({ docKey, label, language, head, tail, gap, onPosition }: CodeViewProps) {
  const host = useRef<HTMLDivElement>(null)
  const report = useRef(onPosition)
  report.current = onPosition
  const theme = useData((s) => s.settings?.general.theme)

  // data-theme을 바꾸는 쪽이 먼저 돌게 한 박자 뒤에
  useEffect(() => {
    const frame = requestAnimationFrame(applyTheme)
    return () => cancelAnimationFrame(frame)
  }, [theme])

  useEffect(() => {
    applyTheme()
    const first = tail === undefined || !head || /[\r\n]$/.test(head) ? head : `${head}\n`
    /** 앞부분의 줄 수. 그 뒤의 줄 번호는 모른다 */
    const headLines = tail ? breaks(first) : Infinity
    const model = monaco.editor.createModel(first + (tail ?? ''), language)
    // 괄호의 색은 설정 파일과 로그에서 뜻이 없다(짝 없는 괄호가 빨갛게 된다). 편집기가 아니라 model의 설정이다
    model.updateOptions({ bracketColorizationOptions: { enabled: false, independentColorPoolPerBracketType: false } })
    const editor = monaco.editor.create(host.current!, {
      model,
      theme: 'infradesk',
      ariaLabel: label,
      readOnly: true,
      // 큰 파일에서 글자를 치면 커서 옆에 잠깐 뜬다
      ...(tail !== undefined && { readOnlyMessage: { value: '큰 파일이라 읽기만 할 수 있어요' } }),
      // editContext를 켜면 한글 조합 중에 다른 곳을 눌렀을 때 글자가 덮일 수 있었다
      editContext: false,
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

    const saved = viewStates.get(docKey)
    if (saved) editor.restoreViewState(saved as monaco.editor.ICodeEditorViewState)
    const tell = (): void => {
      const at = editor.getPosition()
      if (at) report.current({ ...(at.lineNumber <= headLines && { line: at.lineNumber }), column: at.column })
    }
    tell()
    const moved = editor.onDidChangeCursorPosition(tell)
    editor.focus()

    return () => {
      viewStates.set(docKey, editor.saveViewState())
      moved.dispose()
      editor.dispose()
      model.dispose()
    }
  }, [docKey, label, language, head, tail, gap])

  return <div ref={host} className="h-full w-full overflow-hidden" />
}
