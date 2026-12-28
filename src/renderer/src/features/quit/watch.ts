// 앱 끄기와 창 닫기 전의 물음. 저장 안 한 파일의 이름을 main에 알려 두고, main이 물으면 답한다
import type { QuitReason } from '../../../../shared/bridge/quit'
import { holdsQuit, TRANSFER_TITLE, transferBody, workSentences } from '../../../../shared/rules/quit'
import { revealed } from '../../../../shared/rules/text'
import { useData } from '../../stores/data'
import { useWork } from '../files/store'
import { useTransfers } from '../transfer/store'
import { closeNotices, notify } from '../../stores/notices'
import { selectServer } from '../../stores/ui'
import { fileTabId } from '../../../../shared/rules/fileTab'
import { CANCEL, choose } from '../editor/ask'
import { nameOf, saveDoc } from '../editor/save'
import { useDocs } from '../editor/store'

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
  // 맥은 창을 닫아도 앱이 남아서 복사가 이어진다. 맥이 아니면 창을 닫는 것이 끄는 것이다
  const stopsWork = reason !== 'close' || window.api.os !== 'mac'
  const closing = reason === 'close'
  const running = (): { copying: boolean; removing: boolean } => ({
    copying: stopsWork && Object.keys(useWork.getState().pasting).length > 0,
    removing: stopsWork && Object.keys(useWork.getState().removing).length > 0
  })
  const { copying, removing } = running()
  // 로그아웃은 전송 때문에 막지 않는다. 눌러야 이어지는 것과 물음은 적어 뒀으니 묻지 않는다
  const transfers = stopsWork && reason !== 'logout' ? useTransfers.getState().rows.filter(holdsQuit) : []
  const works = workSentences(closing, copying, removing)
  if (files.length === 0 && works.length === 0 && transfers.length === 0) return window.api.answerQuit('proceed')
  asking = true
  const leave = closing ? '닫기' : '끄기'
  /** 복사·삭제만 남았을 때의 창 */
  const askWork = async (sentences: string[]): Promise<void> => {
    const stop = await choose({ title: closing ? '창을 닫을까요?' : '앱을 끌까요?', body: sentences.join('. '), choices: [CANCEL, { id: 'stop', label: leave, variant: 'danger-outline' }] })
    window.api.answerQuit(stop === 'stop' ? 'proceed' : 'cancel')
  }
  try {
    // 저장 안 한 파일을 먼저 묻고, 전송은 따로 묻는다. 전송이 있으면 복사·삭제의 말은 그 창에 적는다
    if (files.length > 0) {
      const picked = await choose({
        title: closing ? '창을 닫을까요?' : '저장 안 한 파일이 있어요',
        body: [closing ? '창을 닫으면 저장 안 한 고친 내용이 사라져요' : '끄면 고친 내용이 사라져요', ...(transfers.length ? [] : works)].join('. '),
        items: files.map(label),
        choices: [CANCEL, { id: 'discard', label: `저장 안 하고 ${leave}`, variant: 'danger-outline' }, { id: 'save', label: `저장하고 ${leave}`, variant: 'primary' }]
      })
      if (picked !== 'discard' && picked !== 'save') return window.api.answerQuit('cancel')
      if (picked === 'save') {
        saving = true
        for (const file of unsaved()) {
          // 다툼 창과 실패 알림이 그 탭 위에 뜨게
          selectServer(file.serverId, fileTabId(file.path))
          if (!(await saveDoc(file.serverId, file.path))) return window.api.answerQuit('cancel')
        }
        if (unsaved().length > 0) return window.api.answerQuit('cancel')
        closeNotices('quit')
        saving = false
      }
      if (transfers.length === 0) return window.api.answerQuit('proceed')
    } else if (transfers.length === 0) {
      return await askWork(works)
    }
    // 묻는 동안 끝났거나 실패했을 수 있다
    const rows = useTransfers.getState().rows
    const left = rows.filter(holdsQuit)
    // 첫 창이 복사·삭제의 말을 이 다음으로 미뤘다. 지금 도는 것을 말한다
    const now = running()
    if (left.length === 0) {
      // 못 끝낸 것이 있으면 말없이 끄지 않는다. main이 기다림을 풀면서 알린다
      const broke = transfers.some(({ id }) => rows.some((row) => row.id === id && row.state !== 'done' && row.state !== 'cancelled'))
      if (broke) return window.api.answerQuit('later')
      const still = workSentences(closing, now.copying, now.removing)
      if (still.length === 0) return window.api.answerQuit('proceed')
      return await askWork(still)
    }
    // 맥이 아니면 창을 닫는 것이 끄는 것이라 "끄기"라고 한다
    const picked = await choose({
      title: TRANSFER_TITLE,
      body: [transferBody(left), ...workSentences(false, now.copying, now.removing)].join('. '),
      choices: [CANCEL, { id: 'stop', label: '멈추고 끄기' }, { id: 'wait', label: '전송 끝나면 끄기', variant: 'primary' }]
    })
    window.api.answerQuit(picked === 'stop' ? 'proceed' : picked === 'wait' ? 'later' : 'cancel')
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
