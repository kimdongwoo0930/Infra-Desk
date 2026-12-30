// 모니터링이 서버에 보내는 명령. 서버의 OS는 이미 알아서 그 OS의 것만 보낸다. 결과는 monitoring/의 파서가 읽는다
import type { Command } from '../run'
import { oneLine } from './common/frame'
import { FAST as LINUX_FAST } from './linux/fast'
import { SLOW as LINUX_SLOW } from './linux/slow'
import { FAST as MAC_FAST } from './mac/fast'
import { SLOW as MAC_SLOW } from './mac/slow'

const command = (label: string, parts: readonly string[]): Command => ({ label, text: oneLine(parts), requester: 'app', risk: 'read' })

export const fastCommand = (mac: boolean): Command => command('서버 상태 읽기', mac ? MAC_FAST : LINUX_FAST)
export const slowCommand = (mac: boolean): Command => command('디스크 사용량 읽기', mac ? MAC_SLOW : LINUX_SLOW)
