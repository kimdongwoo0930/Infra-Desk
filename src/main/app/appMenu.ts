import { Menu, type MenuItemConstructorOptions } from 'electron'
import { IPC } from '../../shared/bridge/bridge'
import type { MenuCommand } from '../../shared/bridge/menu'
import { devMenu } from '../dev/devMenu'
import { sendToWindows } from '../ipc/send'

const command = (
  label: string,
  accelerator: string,
  name: MenuCommand
): MenuItemConstructorOptions => ({
  label,
  accelerator,
  click: () => sendToWindows(IPC.menuCommand, name)
})

const separator: MenuItemConstructorOptions = { type: 'separator' }

export function installAppMenu(): void {
  // 새로고침과 개발자 도구는 개발 실행에만 둔다
  const developerItems: MenuItemConstructorOptions[] = import.meta.env.DEV
    ? [
        separator,
        { role: 'reload', label: '새로고침' },
        { role: 'toggleDevTools', label: '개발자 도구' }
      ]
    : []

  const template: MenuItemConstructorOptions[] = [
    {
      label: 'InfraDesk',
      submenu: [
        { role: 'about', label: 'InfraDesk 정보' },
        separator,
        command('설정…', 'CmdOrCtrl+,', 'settings'),
        separator,
        { role: 'hide', label: 'InfraDesk 가리기' },
        { role: 'hideOthers', label: '기타 가리기' },
        { role: 'unhide', label: '모두 보기' },
        separator,
        { role: 'quit', label: 'InfraDesk 종료' }
      ]
    },
    {
      label: '편집',
      submenu: [
        { role: 'undo', label: '실행 취소' },
        { role: 'redo', label: '다시 실행' },
        separator,
        { role: 'cut', label: '잘라내기' },
        { role: 'copy', label: '복사' },
        { role: 'paste', label: '붙여넣기' },
        { role: 'delete', label: '삭제' },
        { role: 'selectAll', label: '모두 선택' }
      ]
    },
    {
      label: '보기',
      submenu: [
        command('왼쪽 목록', 'CmdOrCtrl+B', 'toggle-left'),
        command('파일 패널', 'Alt+CmdOrCtrl+B', 'toggle-right'),
        separator,
        { role: 'zoomIn', label: '확대' },
        { role: 'zoomOut', label: '축소' },
        { role: 'resetZoom', label: '원래 크기' },
        separator,
        { role: 'togglefullscreen', label: '전체 화면' },
        ...developerItems
      ]
    },
    {
      label: '탭',
      submenu: [
        command('새 터미널', 'CmdOrCtrl+T', 'new-terminal'),
        command('서버 편집', 'CmdOrCtrl+E', 'edit-server'),
        command('탭 닫기', 'CmdOrCtrl+W', 'close-tab')
      ]
    },
    {
      label: '창',
      role: 'window',
      submenu: [
        { role: 'minimize', label: '최소화' },
        { role: 'zoom', label: '확대/축소' },
        // ⌘W는 탭 닫기라서 창 닫기는 ⇧⌘W
        { role: 'close', label: '창 닫기', accelerator: 'Shift+CmdOrCtrl+W' },
        separator,
        { role: 'front', label: '모두 앞으로 가져오기' }
      ]
    }
  ]
  if (import.meta.env.DEV) template.push(devMenu())
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
