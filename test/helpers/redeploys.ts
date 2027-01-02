// 재배포 시험: 마지막으로 확인한 계획의 번호로 시작한다(화면이 하는 것처럼)
import type { Redeploys } from '../../src/main/containers/redeploys'

export function remembering(made: Redeploys) {
  const tickets = new Map<string, string>()
  return {
    ...made,
    async check(id: string, project: string) {
      const got = await made.check(id, project)
      if (got.state === 'ok') tickets.set(project, got.plan.ticket)
      return got
    },
    start: (id: string, project: string, options?: Parameters<Redeploys['start']>[3]) => made.start(id, project, tickets.get(project) ?? '', options)
  }
}
