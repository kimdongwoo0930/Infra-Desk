// 컨테이너 화면의 규칙: 묶기, 차례, 상태 글, 포트 글, 문제만 보기, 고른 것 따라가기
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import type { Container } from '../../src/shared/models/containers'

const load = (name: string): Promise<unknown> => import(`../../src/renderer/src/features/containers/${name}.ts`)
type Rules = typeof import('../../src/renderer/src/features/containers/rules')
const { ALONE, follow, noticeOf, onlyProblems, portsText, problemCount, problemsFirst, runningCount, shortWhy, stacksOf, staleWhy, stateText, step, tilde, idleText, objectMark, removedWhen } = (await load('rules')) as Rules

const DAY = 86_400_000
const HOUR = 3_600_000
const NOW = 100 * DAY

const box = (name: string, over: Partial<Container> = {}): Container => ({ id: name, name, image: 'i', state: 'running', exitCode: 0, oomKilled: false, restarts: 0, restartPolicy: '', hostNetwork: false, networks: [], ports: [], mounts: [], ...over })
const inStack = (project: string, name: string, over: Partial<Container> = {}, oneoff = false): Container =>
  box(name, { compose: { project, service: name, configFiles: [`/home/me/${project}/compose.yml`], dependsOn: [], oneoff }, ...over })

const ALL = [
  box('zeta'),
  inStack('web', 'nginx10'),
  box('alpha', { state: 'exited', exitCode: 1 }),
  inStack('web', 'nginx9', { health: 'unhealthy' }),
  inStack('app2', 'run', { state: 'exited' }, true),
  inStack('app10', 'db')
]

test('스택은 Finder의 차례, 따로 띄운 것은 맨 아래. 읽는 차례가 달라도 같다', () => {
  const look = (all: Container[]): unknown => stacksOf(all).map((s) => [s.title, s.containers.map((c) => c.name)])
  assert.deepEqual(look(ALL), [
    ['app2', ['run']],
    ['app10', ['db']],
    ['web', ['nginx9', 'nginx10']],
    [ALONE, ['alpha', 'zeta']]
  ])
  assert.deepEqual(look([...ALL].reverse()), look(ALL))
  assert.deepEqual(stacksOf(ALL)[2]!.files, ['/home/me/web/compose.yml'])
})

test('문제만 보기와 개요의 차례', () => {
  assert.equal(problemCount(ALL), 2)
  assert.equal(runningCount(ALL), 4)
  assert.deepEqual(onlyProblems(stacksOf(ALL)).map((s) => [s.title, s.containers.map((c) => c.name)]), [['web', ['nginx9']], [ALONE, ['alpha']]])
  assert.deepEqual(problemsFirst(ALL).map((c) => c.name), ['alpha', 'nginx9', 'db', 'nginx10', 'run', 'zeta'])
})

test('상태 글', () => {
  const text = (over: Partial<Container>): string => stateText(box('a', over), NOW)
  assert.equal(text({ startedAt: NOW - 9 * DAY }), '9일째 실행')
  assert.equal(text({ health: 'starting', startedAt: NOW - DAY }), '헬스체크 중')
  assert.equal(text({ health: 'unhealthy' }), '헬스체크 실패')
  assert.equal(text({ state: 'restarting' }), '재시작 반복 중')
  assert.equal(text({ state: 'exited', exitCode: 137, oomKilled: true, finishedAt: NOW - 3 * HOUR }), '메모리 부족으로 꺼짐 · 3시간 전')
  assert.equal(text({ state: 'exited', exitCode: 1, finishedAt: NOW - 3 * HOUR }), '오류로 꺼짐 (1) · 3시간 전')
  assert.equal(text({ state: 'exited', exitCode: 143, finishedAt: NOW - 3 * DAY }), '멈춤 · 3일 전')
  assert.equal(text({ state: 'created' }), '시작한 적 없음')
  assert.equal(text({ state: 'paused' }), '일시정지')
  assert.equal(text({ state: 'dead' }), '망가짐')
  assert.equal(text({ state: 'unknown' }), '상태를 몰라요')
  assert.equal(shortWhy(box('a', { state: 'exited', exitCode: 2 })), '오류')
  assert.equal(shortWhy(box('a')), undefined)
})

const port = (container: number, host?: number, ip = '0.0.0.0', proto: 'tcp' | 'udp' = 'tcp') => ({ container, proto, ...(host !== undefined && { host: { ip, port: host } }) })
const words = (ports: Container['ports'], over: Partial<Container> = {}): unknown => {
  const got = portsText(box('a', { ports, ...over }))
  return [got.main, got.inner, got.reach]
}

test('포트 글: 서버 쪽 번호, 어디에서 접속하는지, 안쪽만, 셋이 넘으면, 많음', () => {
  assert.deepEqual(words([port(80, 8080), port(80, 8080, '::')]), ['8080', '', '밖에서 접속할 수 있음'])
  assert.deepEqual(words([port(6379, 6379, '127.0.0.1')]), ['6379', '', '이 서버만'])
  assert.deepEqual(words([port(5432)]), ['', '5432 컨테이너끼리만', ''])
  assert.deepEqual(words([port(80, 80), port(90, 90, '127.0.0.1')]), ['80, 90', '', '일부는 밖에서 접속할 수 있음'])
  assert.deepEqual(words([port(1, 1), port(2, 2), port(3, 3), port(4, 4), port(5)]), ['1, 2, 3 외 2개', '', '밖에서 접속할 수 있음'])
  assert.deepEqual(words([port(1, 1), port(5432), port(53, undefined, '', 'udp'), port(9)]), ['1', '5432 컨테이너끼리만, 53/udp 컨테이너끼리만 외 1개', '밖에서 접속할 수 있음'])
  assert.deepEqual(words([{ container: 9000, containerTo: 9002, proto: 'tcp', host: { ip: '', port: 19000 } }]), ['19000-19002', '', '밖에서 접속할 수 있음'])
  assert.deepEqual(words([], { manyPorts: true }), ['포트 많음', '', ''])
  assert.deepEqual(words([], { hostNetwork: true }), ['', '', '호스트 네트워크'])
  assert.equal(portsText(box('a', { ports: [port(1, 1), port(2)] })).all, '1 · 밖에서 접속할 수 있음\n2 · 컨테이너끼리만')
})

test('홈은 ~로', () => {
  assert.equal(tilde('/home/me/app/c.yml', 'me'), '~/app/c.yml')
  assert.equal(tilde('/Users/me/c.yml', 'me'), '~/c.yml')
  assert.equal(tilde('/root/c.yml', 'root'), '~/c.yml')
  assert.equal(tilde('/home/meme/c.yml', 'me'), '/home/meme/c.yml')
  assert.equal(tilde('/srv/c.yml', 'me'), '/srv/c.yml')
})

test('고른 것은 번호로, 다시 만들어졌으면 이름으로 따라간다. 위아래로 옮긴다', () => {
  assert.deepEqual(follow({ id: 'a', name: 'a' }, [box('a')]), { id: 'a', name: 'a' })
  assert.deepEqual(follow({ id: 'old', name: 'a' }, [box('a')]), { id: 'a', name: 'a' })
  assert.equal(follow({ id: 'old', name: 'b' }, [box('a')]), undefined)
  const stacks = stacksOf(ALL)
  assert.equal(step(stacks, 'db', 1)!.name, 'nginx9')
  assert.equal(step(stacks, 'db', -1)!.name, 'run')
  assert.equal(step(stacks, 'run', -1)!.name, 'run')
  assert.equal(step(stacks, 'zeta', 1)!.name, 'zeta')
})

test('읽지 못할 때의 글', () => {
  const server = { user: 'ubuntu' }
  assert.equal(noticeOf({ state: 'down' }, server, false).detail, 'sudo systemctl start docker')
  assert.equal(noticeOf({ state: 'down' }, server, true).detail, 'Docker 앱을 켜 주세요')
  assert.equal(noticeOf({ state: 'denied', sudo: 'password' }, server, false).action, 'password')
  assert.equal(noticeOf({ state: 'denied', sudo: 'none' }, server, false).detail, 'docker 그룹에 ubuntu 계정을 넣으면 보여요')
  assert.equal(noticeOf({ state: 'none', searched: ['PATH'] }, server, false).tip, '찾아본 곳\nPATH')
  assert.equal(noticeOf({ state: 'failed', why: 'resting' }, server, false).detail, noticeOf({ state: 'failed', why: 'timeout' }, server, false).detail)
  assert.equal(staleWhy({ state: 'failed', why: 'no-timeout' }, server, false), '이 서버에는 timeout 명령이 없어서 관리자 권한으로 읽지 못해요')
})

test('좁은 목록의 멈춘 것은 까닭이 아니면 일시정지·시작 전·멈춤으로 나눈다', () => {
  assert.equal(idleText(box('a', { state: 'paused' })), '일시정지')
  assert.equal(idleText(box('a', { state: 'created' })), '시작 전')
  assert.equal(idleText(box('a', { state: 'exited', exitCode: 0 })), '멈춤')
})

test('문제만 보기에서 보고 있는 것은 나아도 남긴다', () => {
  const stacks = stacksOf([box('a'), box('b', { state: 'exited', exitCode: 1 })])
  assert.deepEqual(onlyProblems(stacks).flatMap((one) => one.containers.map((c) => c.id)), ['b'])
  assert.deepEqual(onlyProblems(stacks, 'a').flatMap((one) => one.containers.map((c) => c.id)), ['a', 'b'])
})

// 여는 것은 화면의 상태를 그대로 쓰고 api만 가짜. Card는 JSX라서 여기서 옮겨 읽는다
const compiler = 'rolldown/utils'
const { transformSync } = (await import(compiler)) as { transformSync(file: string, source: string): { code: string } }
registerHooks({
  resolve: (specifier, context, next) => (specifier === '@api-impl' ? { url: 'data:text/javascript,export const api = {}; export const terminalSupport = null; export const features = {}', shortCircuit: true } : next(specifier, context)),
  load: (url, context, next) => (url.endsWith('.tsx') ? { format: 'module', shortCircuit: true, source: transformSync(new URL(url).pathname, readFileSync(new URL(url), 'utf8')).code } : next(url, context))
})

interface Opening {
  useContainersUi: { getState(): { picked: Record<string, unknown> } }
  openContainer(serverId: string, picked?: { id: string; name: string }): void
  openContainerList(serverId: string): void
}
const src = (path: string): Promise<unknown> => import(`../../src/renderer/src/${path}`)

test('개요에서 열기: 머리는 목록, 한 줄은 그 컨테이너의 상세', async () => {
  const { useContainersUi, openContainer, openContainerList } = (await src('features/containers/store.ts')) as Opening
  const { useCompose } = (await src('features/containers/compose.ts')) as { useCompose: { getState(): { open: Record<string, string | undefined> }; setState(next: object): void } }
  const { useUi } = (await src('stores/ui.ts')) as { useUi: { getState(): { view: unknown; tabs: Record<string, { activeId: string }> } } }
  const shows = (id: string): void => {
    assert.equal(useUi.getState().tabs[id]?.activeId, 'containers')
    assert.deepEqual(useUi.getState().view, { kind: 'server', serverId: id })
  }

  openContainerList('a')
  shows('a')
  assert.equal(useContainersUi.getState().picked['a'], undefined)

  openContainer('b', { id: 'c1', name: 'web' })
  shows('b')
  assert.deepEqual(useContainersUi.getState().picked['b'], { id: 'c1', name: 'web' })

  // 상세나 재배포 결과를 보던 서버에서도 목록. 다른 서버의 것은 그대로
  openContainer('a', { id: 'c2', name: 'db' })
  useCompose.setState({ open: { a: 'web', b: 'web' } })
  openContainerList('a')
  shows('a')
  assert.equal(useContainersUi.getState().picked['a'], undefined)
  assert.equal(useCompose.getState().open['a'], undefined)
  assert.equal(useCompose.getState().open['b'], 'web')
  assert.ok(useContainersUi.getState().picked['b'])
})

test('카드의 머리는 onOpen이 있을 때만 단추고, 단추 안에 단추가 없다', async () => {
  const { Card } = (await src('components/ui/Card.tsx')) as { Card: (props: object) => never }
  const { createElement } = await import('react')
  const { renderToStaticMarkup } = await import('react-dom/server')
  const html = (props: object): string => renderToStaticMarkup(createElement(Card, { title: '컨테이너', sub: '실행 10 / 11', children: '본문', ...props } as object))
  const action = createElement('button', { type: 'button' }, '자세히')

  const plain = html({})
  assert.doesNotMatch(plain, /<button|<svg/)
  assert.match(plain, /<h2 class="truncate text-body font-bold">컨테이너<\/h2>/)

  for (const props of [{}, { action }]) {
    const opening = html({ onOpen: () => {}, openLabel: '컨테이너 목록 열기, 실행 10 / 11', ...props })
    assert.match(opening, /<h2[^>]*><button type="button" aria-label="컨테이너 목록 열기, 실행 10 \/ 11"/)
    assert.doesNotMatch(opening, /<button(?:(?!<\/button>).)*<button/)
    assert.equal(opening.match(/<button/g)?.length, 'action' in props ? 2 : 1)
  }
})

test('다시 켜기의 글: 을·를과 지운 날', () => {
  assert.deepEqual(['app', 'shop', 'shell', 'main', 'web', 'api-1', 'db-2', '사진', '메모'].map(objectMark), ['를', '를', '을', '을', '를', '을', '를', '을', '를'])
  const now = new Date(2027, 0, 5, 9).getTime()
  assert.deepEqual([new Date(2027, 0, 5, 1), new Date(2027, 0, 4, 23), new Date(2027, 0, 2, 10)].map((at) => removedWhen(at.getTime(), now)), ['오늘 지움', '어제 지움', '3일 전 지움'])
})
