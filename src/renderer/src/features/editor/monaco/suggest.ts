// Monaco의 추천 목록에 우리 것만 올린다
import * as monaco from 'monaco-editor/editor/editor.api.js'
import { completionLimits } from '../../../../../shared/config/limits'
import { suggestions, typedWord } from '../suggest'
import { pathOf } from './models'
import { commonWords } from './words'

/** 커서 둘레에서 낱말을 찾는 범위. 큰 글 전체를 글자마다 훑지 않는다 */
function around(model: monaco.editor.ITextModel, position: monaco.Position): string {
  const at = model.getOffsetAt(position)
  const from = model.getPositionAt(Math.max(0, at - completionLimits.scanChars / 2))
  const to = model.getPositionAt(at + completionLimits.scanChars / 2)
  return model.getValueInRange({ startLineNumber: from.lineNumber, startColumn: from.column, endLineNumber: to.lineNumber, endColumn: to.column })
}

monaco.languages.registerCompletionItemProvider('*', {
  provideCompletionItems(model, position) {
    const typed = typedWord(model.getLineContent(position.lineNumber).slice(0, position.column - 1))
    // 두 글자가 되면 다시 묻게
    if (typed.length < completionLimits.min) return { suggestions: [], incomplete: true }
    const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: position.column - typed.length, endColumn: position.column }
    return {
      // 받은 차례로 보인다: 형식의 이름(자주 쓰는 차례), 그 뒤에 파일의 낱말
      suggestions: suggestions(around(model, position), typed, commonWords(pathOf(model)), completionLimits).map(({ word, common }, index) => ({
        label: word,
        insertText: word,
        range,
        kind: common ? monaco.languages.CompletionItemKind.Keyword : monaco.languages.CompletionItemKind.Text,
        sortText: String(index).padStart(6, '0')
      }))
    }
  }
})
