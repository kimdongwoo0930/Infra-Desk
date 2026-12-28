// 앱 끄기와 창 닫기 전의 물음. 저장 안 한 파일의 이름을 main에 알려 두고, main이 물으면 답한다
import type { QuitReason } from '../../../../shared/bridge/quit'
import { revealed } from '../../../../shared/rules/text'
import { useData } from '../../stores/data'
import { selectServer } from '../../stores/ui'
import { fileTabId } from '../../../../shared/rules/fileTab'
import { CANCEL, choose } from './ask'
import { nameOf, saveDoc } from './save'
import { useDocs } from './store'

interface Unsaved {
  serverId: string
  path: string
}

const unsaved = (): Unsaved[] =>
  Object.entries(useDocs.getState().docs).flatMap(([key, doc]) => {
    const at = key.indexOf('\0')
    return doc.dirty ? [{ serverId: key.slice(0, at), path: key.slice(at + 1) }] : []
  })

const label = ({ serverId, path }: Unsaved): string => `${useData.getState().servers.find((s) => s.id === serverId)?.name ?? ''} · ${revealed(path)}`

let asking = false

async function answer(reason: QuitReason): Promise<void> {
  window.api.answerQuit('seen')
  if (asking) return
  const files = unsaved()
  if (files.length === 0) return window.api.answerQuit('proceed')
  asking = true
  try {
    const leave = reason === 'quit' ? '끄기' : '닫기'
    const picked = await choose({
      title: reason === 'quit' ? '저장 안 한 파일이 있어요' : '창을 닫을까요?',
      body: reason === 'quit' ? '끄면 고친 내용이 사라져요' : '창을 닫으면 저장 안 한 고친 내용이 사라져요',
      items: files.map(label),
      choices: [CANCEL, { id: 'discard', label: `저장 안 하고 ${leave}`, variant: 'danger-outline' }, { id: 'save', label: `저장하고 ${leave}`, variant: 'primary' }]
    })
    if (picked === 'discard') return window.api.answerQuit('proceed')
    if (picked !== 'save') return window.api.answerQuit('cancel')
    for (const file of unsaved()) {
      // 다툼 창과 실패 알림이 그 탭 위에 뜨게
      selectServer(file.serverId, fileTabId(file.path))
      if (!(await saveDoc(file.serverId, file.path))) return window.api.answerQuit('cancel')
    }
    window.api.answerQuit(unsaved().length === 0 ? 'proceed' : 'cancel')
  } finally {
    asking = false
  }
}

let told = ''

function tell(): void {
  const names = unsaved().map((file) => nameOf(file.path))
  const text = JSON.stringify(names)
  if (text === told) return
  told = text
  window.api.unsaved(names)
}

export function watchQuit(): () => void {
  told = ''
  tell()
  const stopDocs = useDocs.subscribe(tell)
  const stopAsk = window.api.onQuitAsk((reason) => void answer(reason))
  return () => {
    stopDocs()
    stopAsk()
  }
}
