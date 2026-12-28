// 글자색 규칙만 담는다. 언어 서버는 넣지 않는다. JSON과 nginx는 Monaco에 규칙이 없어서 작게 만들었다
import * as monaco from 'monaco-editor/editor/editor.api.js'
import 'monaco-editor/languages/definitions/css/register.js'
import 'monaco-editor/languages/definitions/dockerfile/register.js'
import 'monaco-editor/languages/definitions/go/register.js'
import 'monaco-editor/languages/definitions/html/register.js'
import 'monaco-editor/languages/definitions/ini/register.js'
import 'monaco-editor/languages/definitions/java/register.js'
import 'monaco-editor/languages/definitions/javascript/register.js'
import 'monaco-editor/languages/definitions/markdown/register.js'
import 'monaco-editor/languages/definitions/python/register.js'
import 'monaco-editor/languages/definitions/rust/register.js'
import 'monaco-editor/languages/definitions/shell/register.js'
import 'monaco-editor/languages/definitions/sql/register.js'
import 'monaco-editor/languages/definitions/typescript/register.js'
import 'monaco-editor/languages/definitions/xml/register.js'
import 'monaco-editor/languages/definitions/yaml/register.js'

monaco.languages.register({ id: 'json' })
monaco.languages.setMonarchTokensProvider('json', {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'type'],
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/-?\d+(\.\d+)?([eE][+-]?\d+)?/, 'number'],
      [/\b(true|false|null)\b/, 'keyword'],
      [/\/\/.*$/, 'comment']
    ]
  }
})

monaco.languages.register({ id: 'nginx' })
monaco.languages.setMonarchTokensProvider('nginx', {
  tokenizer: {
    root: [
      [/#.*$/, 'comment'],
      // 줄이나 블록의 첫 낱말이 지시어. ^로 시작하는 규칙은 줄의 처음에서만 본다
      [/^(\s*)([a-z_]+)/, ['white', 'type']],
      [/([{;])(\s*)([a-z_]+)/, ['delimiter', 'white', 'type']],
      [/\$\w+/, 'variable'],
      [/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/, 'string'],
      [/\b\d+[kmgsd]?\b/, 'number'],
      [/\b(on|off)\b(?![\w.\/-])/, 'keyword'],
      // 나머지 낱말은 통째로. www-data가 가운데서 갈리지 않게
      [/[A-Za-z_][\w.-]*/, '']
    ]
  }
})
