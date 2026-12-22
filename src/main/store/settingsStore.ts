// settings.json. 창을 만들기 전에 읽는다
import { readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { ThemeName } from '../../shared/bridge'
import { DEFAULT_SETTINGS, type Settings } from '../../shared/models/settings'
import { applyPatch, parseSettings, salvageSettings } from '../../shared/settings'
import { isRecord, JsonDoc, type Raw, type Report, type WriteText } from './jsonDoc'

const VERSION = DEFAULT_SETTINGS.version

/** 화면에 저장돼 있던 설정 글의 길이 */
const LEGACY_MAX = 64 * 1024

export class SettingsStore {
  private readonly doc: JsonDoc<Settings>
  private readonly themePath: string
  private report: Report = () => {}
  /** settings.json이 아직 없어서 화면의 옛 설정을 한 번 받을 수 있다 */
  private legacyPending = false

  constructor(dir: string, write?: WriteText) {
    this.themePath = join(dir, 'theme.json')
    this.doc = new JsonDoc<Settings>({
      path: join(dir, 'settings.json'),
      version: VERSION,
      parse: parseSettings,
      serialize: ({ version: _version, ...rest }) => rest,
      fallback: () => structuredClone(DEFAULT_SETTINGS),
      // 1 → 2: 패널 폭이 생겼다
      migrations: { 1: (old: Raw) => ({ ...salvageSettings(old) }) },
      write
    })
  }

  load(report: Report): void {
    this.report = report
    this.doc.load(report)
    if (this.doc.state !== 'missing') return
    this.legacyPending = true
    // 예전에는 테마만 theme.json에 뒀다
    const theme = this.readThemeFile()
    if (theme) this.doc.data = { ...this.doc.data, general: { ...this.doc.data.general, theme } }
  }

  get(): Settings {
    return structuredClone(this.doc.data)
  }

  /** 틀린 값은 저장하지 않고 지금 값을 돌려준다. 쓰지 못하면 던진다 */
  async update(patch: unknown): Promise<Settings> {
    const next = applyPatch(this.doc.data, patch)
    if (next) await this.save(next)
    return this.get()
  }

  /**
   * 화면(localStorage)에 있던 설정을 옮긴다. settings.json이 없을 때 처음 한 번.
   * 옮길 것이 없으면 아무것도 쓰지 않아서, 다음에 켤 때 다시 물을 수 있다
   */
  async importLegacy(text: unknown): Promise<void> {
    if (!this.legacyPending || typeof text !== 'string') return
    let old: unknown
    try {
      old = text.length <= LEGACY_MAX ? JSON.parse(text) : null
    } catch {
      old = null
    }
    const settings = salvageSettings(old)
    if (!settings) {
      this.report({ title: '예전 설정을 읽지 못했어요', body: '기본값으로 시작해요. 설정에서 다시 골라주세요' })
      return
    }
    await this.save(settings)
  }

  private async save(next: Settings): Promise<void> {
    await this.doc.save(next)
    this.legacyPending = false
    this.retireThemeFile()
  }

  private readThemeFile(): ThemeName | null {
    try {
      const data: unknown = JSON.parse(readFileSync(this.themePath, 'utf8'))
      if (!isRecord(data) || data['version'] !== 1) return null
      return data['theme'] === 'light' || data['theme'] === 'dark' ? data['theme'] : null
    } catch {
      return null
    }
  }

  /** settings.json이 대신한다 */
  private retireThemeFile(): void {
    try {
      renameSync(this.themePath, `${this.themePath}.backup`)
    } catch {
      // 없으면 할 일이 없다
    }
  }
}
