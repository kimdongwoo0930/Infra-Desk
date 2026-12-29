// 전송 줄에 적는 글과 수. 화면 없이 시험한다
import { computerName } from '../../../../shared/config/os'
import type { Skipped, Transfer } from '../../../../shared/models/transfer'
import { transferSpeedAfterMs, transferSpeedWindowMs } from '../../config/transfer'
import { sizeText } from '../editor/describe'

/** 방향마다의 말 */
export const wordsOf = (direction: Transfer['direction']) =>
  direction === 'upload'
    ? { noun: '업로드', what: '올릴 것', coming: '올릴', able: '올릴 수 있는', doing: '올리는 중', did: '올렸어요' }
    : { noun: '다운로드', what: '받을 것', coming: '받을', able: '받을 수 있는', doing: '받는 중', did: '받았어요' }

/** 옮기는 중이거나 차례를 기다린다 */
const moving = (t: Transfer): boolean => t.state === 'waiting' || t.state === 'scanning' || t.state === 'running'
/** 아직 끝나지 않은 것. 멈춰 둔 것과 묻는 것도(취소할 수 있다) */
export const active = (t: Transfer): boolean => moving(t) || t.state === 'paused' || t.state === 'asking'

/** 0~100. 받는 동안 커진 파일도 100을 넘지 않는다. 크기를 모르면 파일 수로 */
export function percentOf(t: Transfer): number {
  if (t.state === 'done') return 100
  const part = t.bytes > 0 ? t.bytesDone / t.bytes : t.files > 0 ? t.filesDone / t.files : 0
  return Math.min(100, Math.max(0, Math.floor(part * 100)))
}

export interface Sample {
  at: number
  bytes: number
}

/** 최근 몇 초의 것만 남기고 더한다. 첫 표본은 속도를 보이기 시작할 때를 재려고 따로 둔다 */
export function sampled(samples: Sample[], next: Sample): Sample[] {
  const kept = samples.filter((one) => next.at - one.at <= transferSpeedWindowMs)
  return [...kept, next]
}

/** 초당 바이트. 아직 보일 만하지 않으면 undefined */
export function speedOf(samples: Sample[], since: number): number | undefined {
  const first = samples[0]
  const last = samples.at(-1)
  if (!first || !last || last.at - since < transferSpeedAfterMs || last.at <= first.at) return undefined
  return Math.max(0, last.bytes - first.bytes) / ((last.at - first.at) / 1000)
}

export function durationText(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds))
  if (s < 60) return `${s}초`
  if (s < 3600) return `${Math.ceil(s / 60)}분`
  const minutes = Math.ceil(s / 60)
  return `${Math.floor(minutes / 60)}시간${minutes % 60 ? ` ${minutes % 60}분` : ''}`
}

/** "링크 3개는 건너뛰었어요". 없으면 undefined */
export function skippedText(skipped: Skipped | undefined): string | undefined {
  if (!skipped) return undefined
  const parts = [
    skipped.links && `링크 ${skipped.links}개`,
    skipped.special && `특수 파일 ${skipped.special}개`,
    skipped.badName && `이름을 못 읽은 것 ${skipped.badName}개`,
    skipped.denied && `권한 없는 것 ${skipped.denied}개`
  ].filter(Boolean)
  return parts.length ? `${parts.join(', ')}는 건너뛰었어요` : undefined
}

const count = (n: number): string => n.toLocaleString('ko-KR')

/** 멈춘 줄의 "41%부터 이어서 업로드해요" */
function fromText(t: Transfer): string {
  const { noun } = wordsOf(t.direction)
  const percent = percentOf(t)
  // %와 "부터" 사이에서 줄이 바뀌지 않게 붙임표(U+2060)를 둔다
  return percent > 0 ? `${percent}%\u2060부터 이어서 ${noun}해요` : `처음부터 ${noun}해요`
}

/** here: 이 컴퓨터를 부르는 말 */
function askText(t: Transfer, here: string): string {
  // 폴더는 어느 쪽의 몇 개인지
  if (t.isFolder && t.ask) {
    const side = t.ask.kind === 'target' ? '덮어쓸' : t.direction === 'upload' ? '올릴' : '서버의'
    return `${side} 파일 ${count(t.ask.count)}개가 그사이 바뀌었어요${t.ask.began ? ' · 덮어쓰다 멈춘 파일이 있어요' : ''}`
  }
  if (t.ask?.kind === 'target') return t.ask.began ? '덮어쓰다 멈춘 파일이 그사이 바뀌었어요' : '덮어쓸 파일이 그사이 바뀌었어요'
  return `${t.direction === 'upload' ? `이 ${here}의` : '서버의'} 파일이 그사이 바뀌었어요`
}

/** 막대 아래 한 줄 */
export function detailText(t: Transfer, speed: number | undefined, here = computerName('mac')): string {
  const files = t.isFolder ? `파일 ${count(t.filesDone)} / ${count(t.files)}` : undefined
  if (t.state === 'stopped') return [t.message ?? '멈췄어요', skippedText(t.skipped)].filter(Boolean).join(' · ')
  if (t.state === 'cancelled') return t.isFolder && t.filesDone > 0 ? `취소함 · 파일 ${count(t.filesDone)}개는 ${wordsOf(t.direction).did}` : '취소함'
  if (t.state === 'done') return [sizeText(t.bytesDone), '끝', skippedText(t.skipped)].filter(Boolean).join(' · ')
  if (t.state === 'paused') {
    // 비밀번호가 필요 없는 서버에서도 확인 때문에 이 상태가 된다
    if (t.needsPassword) return `관리자 권한 확인이 필요해요 · ${fromText(t)}`
    if (t.auto) return `${t.message ?? '연결이 끊겨서 멈췄어요'} · ${fromText(t)}`
    return t.message ?? ['멈춤', t.before && `${count(t.before.failed)}개 실패`, fromText(t)].filter(Boolean).join(' · ')
  }
  if (t.state === 'asking') return askText(t, here)
  if (t.state !== 'running') return '기다리는 중'
  if (t.checking) return '앞부분을 확인하는 중'
  if (t.finishing) return '서버에서 덮어쓰는 중'
  const left = speed && t.bytes > t.bytesDone ? `${durationText((t.bytes - t.bytesDone) / speed)} 남음` : undefined
  return [files, speed === undefined ? undefined : `${sizeText(Math.round(speed))}/s`, left].filter(Boolean).join(' · ') || wordsOf(t.direction).doing
}

/** 막대 아래 줄의 말풍선. 실패했거나 바뀐 파일이 있으면 그 자리도 */
export function detailTitle(t: Transfer, detail: string): string {
  const places = t.ask?.places ?? []
  const more = t.ask && places.length && t.ask.count > places.length ? [`외 ${count(t.ask.count - places.length)}개`] : []
  const failed = t.before ? [t.before.reason] : []
  return [detail, ...(t.place === undefined ? [] : [t.place]), ...places, ...more, ...failed, ...(t.failures ?? [])].join('\n')
}

/** 막대와 그 아래 글의 색. plain은 앱을 껐다 켠 멈춤 */
export function toneOf(t: Transfer): 'danger' | 'plain' | 'warning' | 'going' {
  if (t.state === 'stopped') return 'danger'
  if (t.state === 'asking') return 'warning'
  if (t.state === 'paused') return t.auto || t.message !== undefined ? 'danger' : 'plain'
  return 'going'
}

/** 줄의 작은 단추. 없으면 undefined. admin: 창을 거쳐 관리자 권한으로 다시 한다. hint는 말풍선 */
export function actionOf(t: Transfer): { label: string; answer?: 'source' | 'target'; admin?: true; hint?: string } | undefined {
  const { noun } = wordsOf(t.direction)
  if (t.state === 'paused') return { label: `이어서 ${noun}` }
  if (t.state === 'asking' && t.ask) return { label: t.ask.kind === 'target' ? '그래도 덮어쓰기' : t.isFolder ? `바뀐 파일만 다시 ${noun}` : `처음부터 다시 ${noun}`, answer: t.ask.kind }
  if (t.state === 'stopped' && t.canAdmin) return { label: '관리자로 다시 시도', admin: true, hint: '관리자 권한으로 다시 시도' }
  if (t.state === 'stopped' && t.left) return { label: '다시 시도' }
  return undefined
}

/** leaving(지웠는데 아직 화면에 남은 줄)은 빼고 고른다. 빠르게 거듭 누르면 곧 없어질 줄에 포커스가 간다 */
export const besides = (ids: number[], leaving: ReadonlySet<number>, id: number): number | undefined => neighbor(ids.filter((one) => one === id || !leaving.has(one)), id)

/** 그 줄이 없어지면 갈 곳: 다음 줄, 없으면 앞 줄 */
export function neighbor(ids: readonly number[], id: number): number | undefined {
  const at = ids.indexOf(id)
  return at < 0 ? undefined : (ids[at + 1] ?? ids[at - 1])
}

/** 본 것 뒤에 생긴 줄 가운데 첫 줄 */
export function firstNew(ids: readonly number[], seen: number): number | undefined {
  const added = ids.filter((id) => id > seen)
  return added.length ? Math.min(...added) : undefined
}

/**
 * 도는 것·기다리는 것(시작한 차례) → 멈춘 것 → 끝난 것·취소한 것(새것이 위).
 * held: 지금 보이는 차례(마우스나 포커스가 목록 안에 있다). 그 차례를 두고 새것은 뒤에 붙인다
 */
export function ordered<T extends Transfer>(all: T[], held?: readonly number[]): T[] {
  const group = (t: T): number => (active(t) ? 0 : t.state === 'stopped' ? 1 : 2)
  const sorted = [...all].sort((a, b) => group(a) - group(b) || (group(a) === 0 ? a.id - b.id : b.id - a.id))
  if (!held) return sorted
  const at = new Map(held.map((id, n) => [id, n]))
  return sorted.sort((a, b) => (at.get(a.id) ?? held.length) - (at.get(b.id) ?? held.length))
}

/** "1개 진행 중 · 1개 멈춤" */
export function summaryText(all: Transfer[]): string {
  const running = all.filter(moving).length
  const stopped = all.filter((t) => t.state === 'stopped' || t.state === 'paused' || t.state === 'asking').length
  return [running && `${running}개 진행 중`, stopped && `${stopped}개 멈춤`].filter(Boolean).join(' · ')
}
