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
  notify({ tag: 'quit-failed', tone: 'warning', title: `전송 ${failed.count}개를 못 끝내서 앱을 켜 두었어요`, actions: [{ label: '보기', onClick: () => showTransfers(failed.serverId) }] })
}

export const stopWaiting = (): void => void window.api.quit.stop()

export function watchQuitWait(): () => void {
  const stop = window.api.quit.onChanged(() => void read())
  // 화면을 새로 읽었거나 창을 다시 열었다
  void read()
  return stop
}
