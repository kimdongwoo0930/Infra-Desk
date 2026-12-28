// [전송 끝나면 끄기]의 기다림. 상태는 main이 갖고 있고 여기는 읽어서 보인다
import { create } from 'zustand'
import type { QuitWait } from '../../../../shared/bridge/quit'
import { notify } from '../../stores/notices'
import { showTransfers } from '../transfer/store'

export const useQuitWait = create<{ waiting: QuitWait['waiting'] }>()(() => ({ waiting: null }))

async function read(): Promise<void> {
  const { waiting, failed } = await window.api.quit.state()
  useQuitWait.setState({ waiting })
  if (!failed) return
  const view = [{ label: '보기', onClick: () => showTransfers(failed.serverId) }]
  if (failed.kind === 'transfer') return notify({ tag: 'quit-failed', tone: 'warning', title: `전송 ${failed.count}개를 못 끝내서 앱을 켜 두었어요`, actions: view })
  // 파일 작업의 실패 알림이 이미 떠 있으면 그 자리를 바꾼다. 까닭은 남긴다
  notify({ tag: 'file-work', tone: 'warning', title: `${failed.kind === 'copy' ? '복사' : '삭제'}를 못 끝내서 앱을 켜 두었어요`, ...(failed.message && { body: failed.message }), actions: view })
}

export const stopWaiting = (): void => void window.api.quit.stop()

export function watchQuitWait(): () => void {
  const stop = window.api.quit.onChanged(() => void read())
  // 화면을 새로 읽었거나 창을 다시 열었다
  void read()
  return stop
}
