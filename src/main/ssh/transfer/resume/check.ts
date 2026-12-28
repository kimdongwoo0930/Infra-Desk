// 디스크에서 읽은 것을 믿지 않고 거르는 작은 것들. 틀리면 undefined나 false
import { isRecord, type Raw } from '../../../store/jsonDoc'
import type { Stamp } from '../../../../shared/rules/changed'

export { isRecord, type Raw }

export const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
export const isText = (value: unknown, max = 4096): value is string => typeof value === 'string' && value.length <= max && !value.includes('\0')
/** 경로의 한 칸 */
export const isName = (value: unknown): value is string => isText(value, 1024) && value !== '' && value !== '.' && value !== '..' && !value.includes('/')

export const stamp = (value: unknown): Stamp | undefined =>
  isRecord(value) && isCount(value['size']) && isCount(value['modifiedAt']) ? { size: value['size'], modifiedAt: value['modifiedAt'] } : undefined
