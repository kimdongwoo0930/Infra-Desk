// 앱 끄기와 창 닫기 전의 물음. 저장 안 한 파일의 이름을 main에 알려 두고, main이 물으면 답한다
import type { QuitReason } from '../../../../shared/bridge/quit'
import { revealed } from '../../../../shared/rules/text'
import { useData } from '../../stores/data'
import { useWork } from '../files/store'
import { active } from '../transfer/format'
import { useTransfers } from '../transfer/store'
import { closeNotices, notify } from '../../stores/notices'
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
/** [저장하고 끄기]로 저장하는 중 */
let saving = false

async function answer(reason: QuitReason): Promise<void> {
  window.api.answerQuit('seen')
  if (asking) {
    // 저장이 오래 걸리면 다시 누른 것이 조용하지 않게
    if (saving) notify({ tag: 'quit', tone: 'neutral', title: '저장하고 있어요' })
    return
  }
  const files = unsaved()
  // 맥은 창을 닫아도 앱이 남아서 복사가 이어진다
  const stopsWork = reason === 'quit' || window.api.os !== 'mac'
  const copying = stopsWork && Object.keys(useWork.getState().pasting).length > 0
  const removing = stopsWork && Object.keys(useWork.getState().removing).length > 0
  const moving = stopsWork ? useTransfers.getState().rows.filter((row) => active(row) || row.finishing) : []
  const receiving = moving.some((row) => row.direction === 'download')
  const sending = moving.some((row) => row.direction === 'upload')
  if (files.length === 0 && !copying && !removing && !receiving && !sending) return window.api.answerQuit('proceed')
  asking = true
  try {
    const leave = reason === 'quit' ? '끄기' : '닫기'
    const stops = [
      copying && `복사하는 중이에요. ${reason === 'quit' ? '끄면' : '창을 닫으면'} 멈춰요`,
      receiving && `다운로드하는 중이에요. ${reason === 'quit' ? '끄면' : '창을 닫으면'} 멈춰요`,
      sending && `업로드하는 중이에요. ${reason === 'quit' ? '끄면' : '창을 닫으면'} 멈춰요`,
      removing && `삭제하는 중이에요. ${reason === 'quit' ? '꺼도' : '창을 닫아도'} 서버에서는 지우던 폴더를 끝까지 지워요`
    ]
      .filter(Boolean)
      .join('. ')
    if (files.length === 0) {
      const stop = await choose({ title: reason === 'quit' ? '앱을 끌까요?' : '창을 닫을까요?', body: stops, choices: [CANCEL, { id: 'stop', label: leave, variant: 'danger-outline' }] })
      return window.api.answerQuit(stop === 'stop' ? 'proceed' : 'cancel')
    }
    const picked = await choose({
      title: reason === 'quit' ? '저장 안 한 파일이 있어요' : '창을 닫을까요?',
      body: `${reason === 'quit' ? '끄면 고친 내용이 사라져요' : '창을 닫으면 저장 안 한 고친 내용이 사라져요'}${stops ? `. ${stops}` : ''}`,
      items: files.map(label),
      choices: [CANCEL, { id: 'discard', label: `저장 안 하고 ${leave}`, variant: 'danger-outline' }, { id: 'save', label: `저장하고 ${leave}`, variant: 'primary' }]
    })
    if (picked === 'discard') return window.api.answerQuit('proceed')
    if (picked !== 'save') return window.api.answerQuit('cancel')
    saving = true
    for (const file of unsaved()) {
      // 다툼 창과 실패 알림이 그 탭 위에 뜨게
      selectServer(file.serverId, fileTabId(file.path))
      if (!(await saveDoc(file.serverId, file.path))) return window.api.answerQuit('cancel')
    }
    window.api.answerQuit(unsaved().length === 0 ? 'proceed' : 'cancel')
  } finally {
    if (saving) closeNotices('quit')
    saving = asking = false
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
