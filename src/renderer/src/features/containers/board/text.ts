// 판의 칸에 적는 글
import type { Container, ContainerBusy, ContainerUsage } from '../../../../../shared/models/containers'
import { revealed } from '../../../../../shared/rules/text'
import { BUSY_TEXT } from '../actions'
import { cpuText, memoryText, portItems, REACH, stateText, lookOf } from '../rules'
import { outsidePorts } from './graph'

export interface CardLine {
  text: string
  tone: 'warning' | 'secondary' | 'muted'
  /** 줄여 적은 것의 전부 */
  title?: string
}

/** 둘째 줄: 하는 중인 일, 문제나 멈춤, "이 서버만"인 포트, 아니면 사용량 */
export function cardLine(c: Container, usage: ContainerUsage | undefined, now: number, busy: ContainerBusy | undefined): CardLine {
  if (busy) return { text: BUSY_TEXT(busy), tone: 'muted' }
  const look = lookOf(c)
  if (look === 'problem') return { text: stateText(c, now), tone: 'warning' }
  if (look === 'off') return { text: stateText(c, now), tone: 'muted' }
  const local = portItems(c.ports).filter((one) => one.reach === 'local')
  if (local.length > 0) return { text: `${local.map((one) => one.text).join(', ')} · ${REACH.local}`, tone: 'secondary' }
  if (c.manyPorts) return { text: '포트 많음', tone: 'secondary' }
  if (c.hostNetwork) return { text: '서버 네트워크 그대로', title: '서버의 네트워크를 그대로 써요', tone: 'secondary' }
  return { text: `${cpuText(usage)} · ${memoryText(usage)}`, tone: 'muted' }
}

/** 낱말 뒤의 로·으로. ㄹ 받침과 l은 로. 숫자는 읽는 소리로 */
export function towardMark(word: string): '로' | '으로' {
  const last = [...word.replace(/[^0-9A-Za-z가-힣]/g, '')].pop() ?? ''
  const code = last.charCodeAt(0) - 0xac00
  if (code >= 0 && code <= 11171) return code % 28 === 0 || code % 28 === 8 ? '로' : '으로'
  return /[036mnMN]/.test(last) ? '으로' : '로'
}

/** 화면 읽기 프로그램에 읽어 주는 이름. "nginx, 실행 중, 외부 80·443, api로 이어짐" */
export function cardName(c: Container, now: number, busy: ContainerBusy | undefined, needs: readonly string[]): string {
  const ports = outsidePorts(c)
  const to = needs.map(revealed).join('·')
  return [
    revealed(c.name),
    busy ? BUSY_TEXT(busy) : lookOf(c) === 'running' ? '실행 중' : stateText(c, now),
    ports.length > 0 && `외부 ${ports.join('·')}`,
    to && `${to}${towardMark(to)} 이어짐`
  ]
    .filter(Boolean)
    .join(', ')
}
