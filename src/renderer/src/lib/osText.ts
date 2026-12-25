import { osTextFor } from '../../../shared/config/os'
import { shortcutText, type ShortcutName } from '../../../shared/config/shortcuts'

/** 이 컴퓨터의 OS에 맞는 글 */
export const osText = osTextFor(window.api.os, window.api.testData)

/** 이 컴퓨터에서 보일 단축키 글 */
export const keyText = (name: ShortcutName): string => shortcutText(name, window.api.os)
