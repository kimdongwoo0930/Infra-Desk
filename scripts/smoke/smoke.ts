// 만든 설치 파일을 설치하고 진짜로 켜 본다: node --import ./test/helpers/register.mjs scripts/smoke/smoke.ts [dist] [사진 폴더] [켜 보기용 빌드 폴더]
//
// 내보내는 설치 파일의 앱은 켜지고, 죽지 않고, 디버깅 통로가 막혀 있는 것까지 본다.
// 눌러 보는 것은 같은 커밋의 켜 보기용 빌드(--mode smoke, 통로가 열림)로 한다
//
// 패키징한 앱은 시험용 데이터 폴더 설정을 무시하고 그 컴퓨터의 진짜 데이터와 키체인을 쓴다.
// 그래서 버려지는 GitHub 기계에서만 돈다(guard.ts). 서버는 이 기계의 127.0.0.1에 띄운 연습용이다
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { server } from '../../test/helpers/pool'
import { PASSWORD, USER } from '../../test/helpers/ssh-auth'
import { attach, until, type Page } from './cdp'
import { probeDebugging } from './debugging'
import { smokeBlocked } from './guard'
import { hasRenderer, install, pressKeys, screenshot, unpacked } from './os'

const blocked = smokeBlocked(process.env, process.platform, existsSync)
if (blocked) throw new Error(blocked)

const [dist = 'dist', shots = 'smoke-shots', smokeDist = 'dist-smoke'] = process.argv.slice(2)
const windows = process.platform === 'win32'
const PORT = 9333
const cleanups: (() => unknown)[] = []
const failures: string[] = []
const ok = (label: string): void => console.log(`ok   ${label}`)

mkdirSync(shots, { recursive: true })
const shoot = async (name: string): Promise<void> => {
  await sleep(1000)
  screenshot(resolve(join(shots, `${windows ? 'windows' : 'mac'}-${name}.png`)))
}

let app: ChildProcess | undefined
let page: Page | undefined

async function launch(exe: string): Promise<Page> {
  app = spawn(exe, [`--remote-debugging-port=${PORT}`], { stdio: 'inherit' })
  page = await attach(PORT)
  return page
}

async function quit(): Promise<void> {
  const running = app
  if (!running || running.exitCode !== null) return
  const gone = new Promise((done) => running.once('exit', done))
  // 창을 닫아 평소처럼 끈다. 맥은 창이 없어도 남아서 신호로 끈다
  if (windows) await page!.evaluate('window.close()')
  else running.kill('SIGTERM')
  if ((await Promise.race([gone, sleep(15_000, 'late')])) === 'late') {
    running.kill('SIGKILL')
    throw new Error('앱이 15초 안에 꺼지지 않았어요')
  }
  page!.close()
}

/** 실패해도 나머지를 이어서 볼 것 */
async function step(label: string, what: () => Promise<unknown>): Promise<void> {
  try {
    await what()
    ok(label)
  } catch (error) {
    console.error(`FAIL ${label}: ${String(error)}`)
    failures.push(label)
  }
}

async function main(): Promise<void> {
  const ssh = await server({ after: (fn: () => unknown) => void cleanups.push(fn) } as never)
  const released = install(dist)
  ok('설치')

  await step('내보내는 앱은 켜지고, 디버깅 통로(포트, 파이프)를 열지 않음', async () => {
    for (const way of ['port', 'pipe'] as const) {
      const seen = await probeDebugging(released, way, PORT, async (pid) => {
        if (!hasRenderer(pid)) throw new Error('화면 프로세스가 없어요')
        await shoot(`0-released-${way}`)
      })
      if (seen.exited) throw new Error(`${way}: 앱이 꺼졌어요`)
      if (seen.attached) throw new Error(`${way}: 디버깅 통로에 붙었어요`)
    }
  })

  const exe = unpacked(smokeDist)
  // 위의 확인이 붙는 법을 몰라서 통과한 것이 아닌지. 통로가 열린 빌드에는 붙어야 한다
  await step('켜 보기용 빌드에는 같은 방법으로 붙음', async () => {
    for (const way of ['port', 'pipe'] as const) {
      if (!(await probeDebugging(exe, way, PORT)).attached) throw new Error(`${way}: 붙지 못했어요`)
    }
  })

  const first = await launch(exe)
  await first.see('InfraDesk에 오신 걸 환영해요')
  await shoot('1-first-run')
  await first.click('계속')
  await first.see('첫 서버를 추가해 볼까요?')
  ok('첫 실행에서 테마 고르기')

  await first.click('서버 추가', 'button')
  await first.click('직접 입력')
  await first.fill('main [data-field=name] input', 'practice')
  await first.fill('main [data-field=host] input', '127.0.0.1')
  await first.fill('main [data-field=port] input', String(ssh.port))
  await first.fill('main [data-field=user] input', USER)
  await first.click('비밀번호', '[role=radio]')
  await first.fill('main [data-field=password] input', PASSWORD)
  await first.click('연결 확인 후 저장')
  await first.click('신뢰하고 계속')
  await first.see('부터 연결됨')
  ok('연습용 서버를 비밀번호로 추가해 "연결됨"')
  await shoot('2-main-dark')

  if (windows) {
    const full = (): Promise<boolean> => first.evaluate('window.innerWidth === screen.width && window.innerHeight === screen.height')
    /** --window-controls가 지금 차지하는 너비 */
    const controlsWidth = (): Promise<number> =>
      first.evaluate(`(() => { const el = document.body.appendChild(document.createElement('div')); el.style.width = 'var(--window-controls)'; const width = el.offsetWidth; el.remove(); return width })()`)
    await step('F11로 전체 화면', async () => {
      pressKeys(app!.pid!, '{F11}')
      await until(full, '전체 화면', 10_000)
      await shoot('3-fullscreen')
      await until(async () => (await controlsWidth()) === 0, '전체 화면에서 창 버튼 자리 0', 10_000)
      pressKeys(app!.pid!, '{F11}')
      await until(async () => !(await full()), '전체 화면 끝', 10_000)
      await until(async () => (await controlsWidth()) > 0, '창 모드에서 창 버튼 자리', 10_000)
    })
    const folded = (): Promise<boolean> => first.evaluate(`Boolean(document.querySelector('[aria-label="서버 목록 펴기"]'))`)
    await step('Ctrl+B로 왼쪽 목록 접고 펴기', async () => {
      pressKeys(app!.pid!, '^b')
      await until(folded, '접힌 목록', 10_000)
      pressKeys(app!.pid!, '^b')
      await until(async () => !(await folded()), '펴진 목록', 10_000)
    })
    await step('Ctrl+,로 설정 열기', async () => {
      pressKeys(app!.pid!, '^,')
      await first.see('처음 켤 때 고른 테마예요', 10_000)
    })
  }
  if (!(await first.has('처음 켤 때 고른 테마예요'))) await first.click('', '[aria-label="설정"]')
  await first.see('처음 켤 때 고른 테마예요')
  await shoot('4-settings-dark')
  await first.click('라이트', '[role=radio]')
  await shoot('5-settings-light')
  await first.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await first.see('부터 연결됨')
  await shoot('6-main-light')

  await quit()
  ok('끄기')
  const again = await launch(exe)
  // 저장한 비밀번호를 읽어 저절로 붙는지. 맥은 키체인, Windows는 DPAPI
  await again.click('practice', '[data-drop-server]')
  await again.see('부터 연결됨')
  ok('다시 켜서 저장한 비밀번호로 저절로 "연결됨"')
  await shoot('7-restarted')
  await quit()
}

try {
  await main()
} catch (error) {
  console.error(`FAIL ${String(error)}`)
  // 키체인 창처럼 화면을 막은 것이 있으면 사진에 남는다
  try {
    screenshot(resolve(join(shots, `${windows ? 'windows' : 'mac'}-failed.png`)))
    if (page) console.error(await page.evaluate('document.body.innerText.slice(0, 2000)'))
  } catch (also) {
    console.error(`실패한 화면을 남기지 못했어요: ${String(also)}`)
  }
  failures.push('켜 보기')
} finally {
  app?.kill('SIGKILL')
  for (const cleanup of cleanups) await cleanup()
}
if (failures.length > 0) console.error(`실패 ${failures.length}개: ${failures.join(', ')}`)
process.exit(failures.length > 0 ? 1 : 0)
