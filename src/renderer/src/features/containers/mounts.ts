// 마운트의 서버 쪽 자리를 오른쪽 파일 트리에서 연다. 파일이면 그 파일이 있는 폴더로
import type { ContainerMount } from '../../../../shared/models/containers'
import { revealed } from '../../../../shared/rules/text'
import { api } from '../../api'
import { changeSettings, useData } from '../../stores/data'
import { goToPath, openTree, selectPath } from '../../stores/files'
import { notify } from '../../stores/notices'
import { useUi } from '../../stores/ui'

/** 거르거나 자른 경로, 메모리에 둔 것, 맥의 볼륨(가상 머신 안)은 서버의 파일로 열 수 없다 */
export const openable = (mount: ContainerMount, mac: boolean): boolean =>
  !mount.inexact && mount.source.startsWith('/') && revealed(mount.source) === mount.source && (mount.type === 'bind' || (mount.type === 'volume' && !mac))

function showFiles(): void {
  if (useUi.getState().narrow) useUi.setState({ narrowRight: true })
  else if (!useData.getState().settings?.general.rightPanel) changeSettings(() => ({ general: { rightPanel: true } }))
}

export async function showInTree(serverId: string, path: string): Promise<void> {
  showFiles()
  await openTree(serverId)
  const refused = await goToPath(serverId, path)
  if (!refused) return
  const parent = path.slice(0, path.lastIndexOf('/')) || '/'
  const listed = await api.files.list(serverId, parent)
  const file = listed.ok && listed.value.entries.some((entry) => entry.path === path)
  if (!file || (await goToPath(serverId, parent))) return notify({ tag: 'mount-open', tone: 'warning', title: refused })
  selectPath(serverId, path)
}
