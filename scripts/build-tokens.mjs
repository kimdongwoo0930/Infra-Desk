// design/system/tokens.json -> src/renderer/src/styles/tokens.css
// design/system은 저장소에 없으므로 `npm run tokens`로만 실행하고 결과를 커밋한다
import { readFileSync, writeFileSync } from 'node:fs'

const source = new URL('../design/system/tokens.json', import.meta.url)
const target = new URL('../src/renderer/src/styles/tokens.css', import.meta.url)
const tokens = JSON.parse(readFileSync(source, 'utf8'))

const themes = tokens.color.themes.map((theme) => theme.id)
const colors = tokens.color.tokens
const shadows = tokens.shadow.tokens
const styles = tokens.type.groups.flatMap((group) =>
  group.styles.map((style) => ({ ...style, family: group.family }))
)

const block = (selector, lines) => `${selector} {\n${lines.map((l) => `  ${l}`).join('\n')}\n}\n`

// 테마마다 값이 다른 것은 --id-* 변수로 두고 @theme에서 가리킨다
const themeBlocks = themes.map((theme, index) => {
  const selector = index === 0 ? `:root,\n[data-theme='${theme}']` : `[data-theme='${theme}']`
  return block(selector, [
    `color-scheme: ${theme};`,
    ...colors.map((t) => `--id-${t.name}: ${t.value[theme]};`),
    ...shadows.map((t) => `--id-${t.name}: ${t.value[theme]};`)
  ])
})

const theme = block('@theme inline', [
  // 토큰에 없는 값은 쓸 수 없게 Tailwind 기본값을 비운다
  '--color-*: initial;',
  '--font-*: initial;',
  '--text-*: initial;',
  '--radius-*: initial;',
  '--shadow-*: initial;',
  '--inset-shadow-*: initial;',
  '--drop-shadow-*: initial;',
  '',
  ...colors.map((t) => `--color-${t.name}: var(--id-${t.name});`),
  '',
  ...Object.entries(tokens.type.families).map(([name, value]) => `--font-${name}: ${value};`),
  '--default-font-family: var(--font-sans);',
  '--default-mono-font-family: var(--font-mono);',
  '',
  ...styles.flatMap((s) => [
    `--text-${s.name}: ${s.fontSize};`,
    `--text-${s.name}--line-height: ${s.lineHeight};`,
    `--text-${s.name}--font-weight: ${s.fontWeight};`
  ]),
  '',
  `--spacing: ${tokens.spacing.tokens[0].value};`,
  // h-control-md, h-header-height 처럼 쓴다
  ...tokens.size.tokens.map((t) => `--spacing-${t.name}: ${t.value};`),
  '',
  // rounded-sm / md / lg / full
  ...tokens.radius.tokens.map((t) => `--${t.name}: ${t.value};`),
  '',
  ...shadows.map((t) => `--${t.name}: var(--id-${t.name});`)
])

// 코드 글자 스타일은 글꼴까지 같이 묶는다
const monoUtilities = styles
  .filter((s) => s.family !== 'sans')
  .map((s) => block(`@utility text-${s.name}`, [`font-family: var(--font-${s.family});`]))

const header =
  '/* 생성된 파일이에요. 직접 고치지 말고 design/system/tokens.json을 고친 뒤 `npm run tokens`를 실행해요. */\n'

writeFileSync(target, [header, ...themeBlocks, theme, ...monoUtilities].join('\n'))
