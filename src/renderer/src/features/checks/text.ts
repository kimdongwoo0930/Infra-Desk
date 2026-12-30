// "확인할 것"의 글. 판단은 main(monitoring/checks)이 한다
import type { CheckKind, ServerCheck } from '../../../../shared/models/overview'
import { usageDangerPercent } from '../../../../shared/config/usage'
import { middled } from '../../../../shared/rules/text'
import { checkMountShownChars, checkTipRows } from '../../config/lists'
import { clock, size } from '../../lib/format'

const SHARED = '여러 서버의 연결이 같이 나빠요. 이 컴퓨터의 인터넷일 수 있어요'

/** 왜 그렇게 보는지와 무엇을 보면 되는지 */
export const WHY: Record<CheckKind, string> = {
  cpu: '최근 5분 평균이에요. 많이 쓰는 프로그램은 모니터링 탭에 있어요',
  steal: '가상 서버에 CPU를 덜 주는 시간이에요. 계속되면 서비스 업체에 물어보세요',
  iowait: 'CPU가 디스크를 기다린 시간이에요. 모니터링 탭의 CPU를 보세요',
  memory: '모자라면 프로그램이 느려지거나 꺼질 수 있어요. 많이 쓰는 프로그램은 모니터링 탭에 있어요',
  disk: '가득 차면 저장이 안 되고 프로그램이 멈출 수 있어요. 큰 파일이나 오래된 기록을 지워 보세요',
  inode: '작은 파일이 너무 많으면 자리가 남아도 새 파일을 만들 수 없어요. 파일이 많이 쌓인 폴더를 찾아보세요',
  growth: '남아 있는 기록으로 어림했어요. 모니터링 탭의 디스크를 보세요',
  slow: '서버가 바쁘거나 가는 길의 인터넷이 느린 거예요. 평소는 남아 있는 기록의 가운데 값이에요. 모니터링 탭의 응답 시간을 보세요',
  loss: '다시 보내는 것이 많으면 접속이 느려지거나 끊겨요. 모니터링 탭의 응답 시간을 보세요',
  drops: '저절로 끊긴 것만 세요. 서버와 인터넷을 확인해 보세요'
}

/** mount가 있으면 문장은 mount 뒤에 title을 붙인 것이다. 카드가 마운트 이름만 코드 글꼴로 그린다 */
interface CheckText {
  mount?: string
  title: string
  value?: string
}

export function checkText(check: ServerCheck): CheckText {
  const { kind, percent = 0, mount: at = '', fullInDays, bytesPerDay = 0, swap, usualMs, nowMs, count, times, free = 0 } = check
  const perDay = `하루 ${size(bytesPerDay)}씩`
  const mount = middled(at, checkMountShownChars)
  const text: Record<CheckKind, () => CheckText> = {
    cpu: () => ({ title: 'CPU를 많이 쓰고 있어요', value: `5분 평균 ${percent}%` }),
    steal: () => ({ title: '서버를 빌려준 쪽에서 CPU를 덜 주고 있어요', value: `다른 이용자가 쓴 몫 ${percent}%` }),
    iowait: () => ({ title: '디스크가 느려서 기다리고 있어요', value: `${percent}%` }),
    memory: () => ({ title: percent < usageDangerPercent ? '메모리를 많이 쓰고 있어요' : '메모리가 거의 찼어요', value: swap ? `${percent}% · 스왑 ${size(swap)}` : `${percent}%` }),
    disk: () => ({
      mount,
      title: `에 ${size(free)} 남았어요`,
      value: fullInDays === undefined ? `${percent}%` : `${percent}% · 약 ${fullInDays}일 뒤 가득 차요, ${perDay}`
    }),
    inode: () => ({ mount, title: `에 만들 수 있는 파일 수가 거의 찼어요`, value: `${percent}%` }),
    growth: () => ({ mount, title: `가 약 ${fullInDays}일 뒤 가득 차요`, value: perDay }),
    slow: () => ({ title: '응답이 평소보다 느려요', value: `평소 ${usualMs} ms, 지금 ${nowMs} ms` }),
    loss: () => ({ title: '보낸 데이터가 자꾸 다시 보내져요', value: `${percent}%` }),
    drops: () => ({ title: `최근 1시간에 ${count}번 끊겼어요`, value: times?.map((at) => clock(at)).join(' · ') })
  }
  const found = text[kind]()
  if (!check.shared) return found
  return { ...found, value: found.value ? `${found.value} · ${SHARED}` : SHARED }
}

export const checkTitle = (check: ServerCheck): string => {
  const { mount = '', title } = checkText(check)
  return `${mount}${title}`
}

export const checkLine = (check: ServerCheck): string => {
  const { value } = checkText(check)
  return value ? `${checkTitle(check)} · ${value}` : checkTitle(check)
}

/** 말풍선의 글. checks는 심한 것부터다 */
export const checkTip = (checks: readonly ServerCheck[]): string =>
  [...checks.slice(0, checkTipRows).map(checkLine), ...(checks.length > checkTipRows ? [`외 ${checks.length - checkTipRows}개`] : [])].join('\n')

export const checkKey = (check: ServerCheck): string => `${check.kind} ${check.mount ?? ''}`
