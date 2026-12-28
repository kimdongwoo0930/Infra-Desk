// 편집기의 색. 화면의 토큰(--id-*)에서 읽고, 토큰에 없는 글자색만 시안의 값을 둔다
import * as monaco from 'monaco-editor/editor/editor.api.js'

/** 시안 FileEditor / LightFile */
const SYNTAX = {
  dark: { bg: '#121213', key: '#8AB4F8', string: '#A8D8A0', number: '#F2C46D', keyword: '#C4A7F5', line: '#5C5C64' },
  light: { bg: '#FFFFFF', key: '#1E40AF', string: '#047857', number: '#A94D08', keyword: '#6D28D9', line: '#9A9A96' }
}

/** 지금 화면의 테마를 편집기에 입힌다 */
export function applyTheme(): void {
  const light = document.documentElement.dataset.theme === 'light'
  const look = light ? SYNTAX.light : SYNTAX.dark
  const style = getComputedStyle(document.documentElement)
  const token = (name: string): string => style.getPropertyValue(`--id-${name}`).trim()
  const rule = (name: string, color: string) => ({ token: name, foreground: color.slice(1) })
  monaco.editor.defineTheme('infradesk', {
    base: light ? 'vs' : 'vs-dark',
    inherit: true,
    rules: [
      { token: '', foreground: token('ink').slice(1) },
      rule('type', look.key),
      rule('tag', look.key),
      rule('attribute.name', look.key),
      rule('string', look.string),
      rule('string.yaml', look.string),
      rule('attribute.value', look.string),
      rule('number', look.number),
      rule('keyword', look.keyword),
      rule('variable', look.number),
      rule('comment', token('ink-muted'))
    ],
    colors: {
      'editor.background': look.bg,
      'editor.foreground': token('ink'),
      'editorLineNumber.foreground': look.line,
      'editorLineNumber.activeForeground': token('ink'),
      'editorCursor.foreground': token('ink'),
      'editor.lineHighlightBackground': '#00000000',
      'editor.lineHighlightBorder': '#00000000',
      'editorWidget.background': token('surface'),
      'editorWidget.border': token('line'),
      'input.background': token('surface-input'),
      'input.border': token('line-control'),
      'input.foreground': token('ink'),
      focusBorder: token('accent')
    }
  })
  monaco.editor.setTheme('infradesk')
}
