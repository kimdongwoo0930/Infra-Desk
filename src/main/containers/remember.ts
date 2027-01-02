// 지금의 컨테이너에서 compose 스택을 기억한다. 라벨은 이미지를 만든 사람도 적을 수 있어, 새로 기억하거나 바뀐 스택은
// 그 이미지의 라벨을 한 번 보고 이미지에서 온 것이면 적지 않는다. Electron을 가져오지 않는다
import type { Container } from '../../shared/models/containers'
import { containersRecheckMs } from '../config/containers'
import type { KnownStack, KnownStacks } from '../store/knownStacks'
import type { ContainerReader } from './reader'
import { stacksSeen } from './reviveList'

const keyOf = ({ project, workingDir, files, envFiles }: KnownStack): string => JSON.stringify([project, workingDir, files, envFiles])

export function createRemember(known: Pick<KnownStacks, 'list' | 'note'>, now: () => number = () => performance.now()) {
  /** 이미지 번호 → 라벨에 compose 경로가 있다. 번호의 라벨은 바뀌지 않는다 */
  const labeled = new Map<string, boolean>()
  /** 서버 → 읽는 중이거나, 못 읽어 이 때까지 다시 묻지 않는다 */
  const held = new Map<string, number>()
  /** 읽었는데 답이 없던 것(이미지가 지워짐): '컨테이너 이미지'. 컨테이너가 바뀌면 다시 묻는다 */
  const unanswered = new Set<string>()

  return async function remember(serverId: string, containers: readonly Container[], reader: Pick<ContainerReader, 'imageLabels'>, server: string): Promise<void> {
    const have = new Set(known.list(serverId).filter((one) => one.server === server).map(keyOf))
    const stacks = containers.flatMap((container) => stacksSeen([container]).map((stack) => ({ container, old: have.has(keyOf(stack)) })))
    const open = stacks.filter(({ container: { id, imageId }, old }) => !old && imageId && !labeled.has(imageId) && !unanswered.has(`${id} ${imageId}`))
    const ask = [...new Set(open.map(({ container }) => container.imageId!))]
    if (ask.length > 0 && now() >= (held.get(serverId) ?? 0)) {
      held.set(serverId, Infinity)
      let read: Map<string, boolean> | undefined
      try {
        read = await reader.imageLabels(ask)
      } finally {
        for (const [image, has] of read ?? []) labeled.set(image, has)
        if (read) {
          for (const { container } of open) if (!read.has(container.imageId!)) unanswered.add(`${container.id} ${container.imageId}`)
          held.delete(serverId)
        } else held.set(serverId, now() + containersRecheckMs)
      }
    }
    const clean = stacks.filter(({ container: { imageId }, old }) => old || (imageId !== undefined && labeled.get(imageId) === false))
    await known.note(serverId, stacksSeen(clean.map(({ container }) => container)).map((stack) => ({ ...stack, server })))
  }
}
