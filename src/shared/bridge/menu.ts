// 앱 메뉴 → 화면으로 보내는 명령. 여기 있는 이름만 오간다
export const MENU_COMMANDS = ['settings', 'toggle-left', 'toggle-right', 'new-terminal', 'edit-server', 'save', 'close-tab', 'zoom-in', 'zoom-out', 'zoom-reset'] as const

export type MenuCommand = (typeof MENU_COMMANDS)[number]
