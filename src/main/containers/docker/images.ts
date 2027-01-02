// 이미지 inspect의 한 줄을 이미지 하나로. 이름과 볼륨 자리는 이미지를 만든 사람이 정한 것이라 모양을 확인한다
import { IMAGE_REF } from '../../../shared/rules/imageRef'
import { printable } from '../../../shared/rules/text'
import { containerImagesMax, containerItemsMax, containerMountPathMaxChars } from '../../config/containers'
import type { ImageInfo, Images } from '../tool'
import { body } from './answer'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function imageOf(line: string): ImageInfo | undefined {
  let fields: unknown
  try {
    fields = JSON.parse(line)
  } catch {
    return undefined
  }
  if (!isRecord(fields)) return undefined
  const { id, names, size, created, ports, volumes } = fields
  if (typeof id !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(id)) return undefined
  const at = typeof created === 'string' ? Date.parse(created) : NaN
  return {
    id,
    names: (Array.isArray(names) ? names : []).filter((name): name is string => typeof name === 'string' && IMAGE_REF.test(name) && !name.includes('<none>')).slice(0, containerItemsMax),
    size: typeof size === 'number' && Number.isSafeInteger(size) && size > 0 ? size : 0,
    ...(Number.isFinite(at) && at > 0 && { createdAt: at }),
    ports: Object.keys(isRecord(ports) ? ports : {}).flatMap((key) => {
      const found = /^(\d{1,5})\/(tcp|udp)$/.exec(key)
      const container = Number(found?.[1])
      return found && container > 0 && container <= 65_535 ? [{ container, proto: found[2] as 'tcp' | 'udp' }] : []
    }).slice(0, containerItemsMax),
    // 거르거나 자르면 다른 경로가 되는 것은 뺀다
    volumes: Object.keys(isRecord(volumes) ? volumes : {}).filter((path) => path.startsWith('/') && path.length <= containerMountPathMaxChars && printable(path) === path).slice(0, containerItemsMax)
  }
}

export function readImages(stdout: string): Images | undefined {
  const lines = body(stdout)
  if (!lines) return undefined
  for (const problem of ['untrusted', 'slow', 'gone'] as const) if (lines.includes(problem)) return { images: [], problem }
  const images = lines.flatMap((line) => (line.startsWith('i ') ? (imageOf(line.slice(2)) ?? []) : []))
  return { images: images.slice(0, containerImagesMax), ...(lines.includes('more') && { more: true as const }) }
}
