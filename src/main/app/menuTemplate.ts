// 앱 메뉴의 내용. Electron을 부르지 않아서 시험할 수 있다
import type { MenuItemConstructorOptions } from 'electron'
import type { MenuCommand } from '../../shared/bridge/menu'
import type { Os } from '../../shared/config/os'
import { accelerator } from '../../shared/config/shortcuts'

export interface MenuParts {
  send: (command: MenuCommand) => void
  /** 개발 실행: 새로고침과 개발자 도구 */
  developer: boolean
  /** 터미널이 아직 없으면 [새 터미널]은 꺼 둔다 */
  terminal: boolean
  /** 개발 실행의 "개발" 메뉴 */
  extra?: MenuItemConstructorOptions[]
}

const separator: MenuItemConstructorOptions = { type: 'separator' }

const ZOOM_ALSO = [
  ['CmdOrCtrl+=', 'zoom-in'],
  ['CmdOrCtrl+numadd', 'zoom-in'],
  ['CmdOrCtrl+numsub', 'zoom-out'],
  ['CmdOrCtrl+num0', 'zoom-reset']
] as const

/** 맥이 아니면 메뉴 줄은 보이지 않고 단축키만 돈다. 맥에만 있는 항목은 뺀다 */
export function menuTemplate(os: Os, { send, developer, terminal, extra = [] }: MenuParts): MenuItemConstructorOptions[] {
  const mac = os === 'mac'
  const onMac = (...items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] => (mac ? items : [])
  const command = (label: string, keys: string, name: MenuCommand): MenuItemConstructorOptions => ({
    label,
    accelerator: keys,
    click: () => send(name)
  })
  // 맥이 아니면 화면에는 Ctrl+Shift+글자를 적는다. Shift 없는 것은 터미널 밖에서 그대로 돈다(터미널에서는 셸이 먼저 받는다)
  const plain = (keys: string, name: MenuCommand): MenuItemConstructorOptions[] =>
    mac ? [] : [{ ...command('', keys, name), visible: false }]

  return [
    {
      label: 'InfraDesk',
      submenu: [
        { role: 'about', label: 'InfraDesk 정보' },
        separator,
        command('설정…', accelerator('settings'), 'settings'),
        separator,
        ...onMac(
          { role: 'hide', label: 'InfraDesk 가리기' },
          { role: 'hideOthers', label: '기타 가리기' },
          { role: 'unhide', label: '모두 보기' },
          separator
        ),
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
        command('왼쪽 목록', accelerator('toggleLeft', os), 'toggle-left'),
        ...plain('CmdOrCtrl+B', 'toggle-left'),
        command('파일 패널', accelerator('toggleRight'), 'toggle-right'),
        separator,
        // 터미널에 포커스가 있으면 글자 크기, 아니면 화면 확대. 화면이 가른다. 둘이 같이 바뀌지 않게 role을 쓰지 않는다
        command('확대', accelerator('fontBigger'), 'zoom-in'),
        command('축소', accelerator('fontSmaller'), 'zoom-out'),
        command('원래 크기', accelerator('fontReset'), 'zoom-reset'),
        // Shift 없이 누르는 =와 숫자판
        ...ZOOM_ALSO.map(([keys, name]) => ({ ...command('', keys, name), visible: false })),
        separator,
        { role: 'togglefullscreen', label: '전체 화면' },
        ...(developer
          ? [separator, { role: 'reload' as const, label: '새로고침' }, { role: 'toggleDevTools' as const, label: '개발자 도구' }]
          : [])
      ]
    },
    {
      label: '탭',
      submenu: [
        { ...command('새 터미널', accelerator('newTerminal', os), 'new-terminal'), enabled: terminal },
        command('서버 편집', accelerator('editServer', os), 'edit-server'),
        command('저장', accelerator('save', os), 'save'),
        command('탭 닫기', accelerator('closeTab', os), 'close-tab'),
        ...plain('CmdOrCtrl+T', 'new-terminal').map((item) => ({ ...item, enabled: terminal })),
        ...plain('CmdOrCtrl+E', 'edit-server'),
        ...plain('CmdOrCtrl+W', 'close-tab')
      ]
    },
    {
      label: '창',
      ...(mac && { role: 'window' as const }),
      submenu: [
        { role: 'minimize', label: '최소화' },
        ...onMac({ role: 'zoom', label: '확대/축소' }),
        { role: 'close', label: '창 닫기', accelerator: accelerator('closeWindow', os) },
        ...onMac(separator, { role: 'front', label: '모두 앞으로 가져오기' })
      ]
    },
    ...extra
  ]
}
