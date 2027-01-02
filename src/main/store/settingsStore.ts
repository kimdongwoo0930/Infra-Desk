// settings.json. 창을 만들기 전에 읽는다
import { readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import type { ThemeName } from '../../shared/bridge/bridge'
import { DEFAULT_SETTINGS } from '../../shared/config/settings'
import type { Settings } from '../../shared/models/settings'
import { applyPatch, parseSettings, salvageSettings } from '../../shared/rules/settings'
import { isRecord, JsonDoc, type Raw, type Report, type WriteText } from './jsonDoc'
import { legacySettingsMaxChars } from '../config/files'

const VERSION = DEFAULT_SETTINGS.version

/** 없던 칸만 기본값으로 채운다. 다른 값은 건드리지 않는다 */
const addKeepalive = (old: Raw): Raw => ({
  ...old,
  ...(isRecord(old['servers']) && { servers: { keepaliveSec: DEFAULT_SETTINGS.servers.keepaliveSec, ...old['servers'] } })
})

const addMarkDownloads = (old: Raw): Raw => ({
  ...old,
  ...(isRecord(old['files']) && { files: { markDownloads: DEFAULT_SETTINGS.files.markDownloads, ...old['files'] } })
})

const addCheckLines = (old: Raw): Raw => {
  const { cpuCheckPercent, memoryCheckPercent, diskCheckPercent } = DEFAULT_SETTINGS.monitoring
  return { ...old, ...(isRecord(old['monitoring']) && { monitoring: { cpuCheckPercent, memoryCheckPercent, diskCheckPercent, ...old['monitoring'] } }) }
}

const addHomeView = (old: Raw): Raw => ({
  ...old,
  ...(isRecord(old['general']) && { general: { homeView: DEFAULT_SETTINGS.general.homeView, ...old['general'] } })
})

const addContainerView = (old: Raw): Raw => ({
  ...old,
  ...(isRecord(old['containers']) && { containers: { view: DEFAULT_SETTINGS.containers.view, ...old['containers'] } })
})

export class SettingsStore {
  private readonly doc: JsonDoc<Settings>
  private readonly themePath: string
  private report: Report = () => {}
  /** settings.json이 아직 없어서 화면의 옛 설정을 한 번 받을 수 있다 */
  private legacyPending = false
  /** 옮겨 둔 파일 자리에 기본값을 적어야 한다 */
  needsWrite = false

  constructor(dir: string, write?: WriteText) {
    this.themePath = join(dir, 'theme.json')
    this.doc = new JsonDoc<Settings>({
      path: join(dir, 'settings.json'),
      version: VERSION,
      parse: parseSettings,
      serialize: ({ version: _version, ...rest }) => rest,
      fallback: () => structuredClone(DEFAULT_SETTINGS),
      // 1 → 2: 패널 폭이 생겼다. 2 → 3: 연결 신호 간격이 생겼다. 3 → 4: 받은 파일의 표시가 생겼다. 4 → 5: "확인할 것"의 선이 생겼다. 5 → 6: 홈을 보는 방식이 생겼다. 6 → 7: 컨테이너를 보는 방식이 생겼다. 7 → 8: 판으로 보기가 생겼다(옛 판의 앱은 그 값을 모른다)
      migrations: { 1: (old: Raw) => ({ ...salvageSettings(old) }), 2: addKeepalive, 3: addMarkDownloads, 4: addCheckLines, 5: addHomeView, 6: addContainerView, 7: (old: Raw) => old },
      startNote: '기본값으로 시작해요',
      write
    })
  }

  load(report: Report): void {
    this.report = report
    this.doc.load(report)
    const { state } = this.doc
    if (state === 'loaded') return
    // 읽지 못한 파일이 있으면 처음 쓰는 사람이 아니다. 첫 실행 화면도, 옛 설정 옮기기도 하지 않는다
    const used = state !== 'missing' || this.doc.movedCopies().length > 0
    this.legacyPending = !used
    this.needsWrite = state === 'moved'
    // 예전에는 테마만 theme.json에 뒀다
    const theme = this.readThemeFile() ?? (used ? 'dark' : null)
    if (theme) this.doc.data = { ...this.doc.data, general: { ...this.doc.data.general, theme } }
  }

  /** 지금 값을 적는다 */
  persist(): Promise<void> {
    this.needsWrite = false
    return this.save(this.doc.data)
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
   * 화면(localStorage)에 있던 설정을 옮긴다. 처음 한 번.
   * 화면이 그 값을 다시 보내지 않아도 되면 true (옮겼거나, 옮길 때가 지났다)
   */
  async importLegacy(text: unknown): Promise<boolean> {
    if (typeof text !== 'string' || this.doc.state === 'blocked') return false
    if (!this.legacyPending) return true
    let old: unknown
    try {
      old = text.length <= legacySettingsMaxChars ? JSON.parse(text) : null
    } catch {
      old = null
    }
    const settings = salvageSettings(old)
    if (!settings) {
      this.legacyPending = false
      this.report({ title: '예전 설정을 읽지 못했어요', body: '기본값으로 시작해요. 설정에서 다시 골라주세요' })
      return true
    }
    // 화면이 보낸 글이다. 받는 폴더는 여기로 바꾸지 못한다
    await this.save({ ...settings, files: { ...settings.files, downloadDir: this.doc.data.files.downloadDir } })
    return true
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
