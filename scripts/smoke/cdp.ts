// 원격 디버깅 포트로 화면에 붙는 작은 도구. 의존성을 늘리지 않으려고 직접 쓴다
import { setTimeout as sleep } from 'node:timers/promises'

export async function until<T>(what: () => Promise<T | undefined | false>, label: string, ms = 30_000): Promise<T> {
  const end = Date.now() + ms
  let last: unknown
  while (Date.now() < end) {
    try {
      const value = await what()
      if (value) return value
    } catch (error) {
      last = error
    }
    await sleep(200)
  }
  throw new Error(`기다리던 것이 오지 않았어요: ${label}${last ? ` (${String(last)})` : ''}`)
}

export async function attach(port: number) {
  const url = await until(async () => {
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[]
    return targets.find((t) => t.type === 'page' && t.url.startsWith('app://'))?.webSocketDebuggerUrl
  }, '앱의 화면', 60_000)
  const socket = new WebSocket(url)
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = () => reject(new Error('디버깅 소켓을 열지 못했어요'))
  })
  let id = 0
  const waiting = new Map<number, (message: { result?: any; error?: { message: string } }) => void>()
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data))
    waiting.get(message.id)?.(message)
    waiting.delete(message.id)
  }
  const send = (method: string, params: object = {}): Promise<any> =>
    new Promise((resolve, reject) => {
      const mine = ++id
      const timer = setTimeout(() => reject(new Error(`${method}에 답이 없어요`)), 20_000)
      waiting.set(mine, ({ result, error }) => {
        clearTimeout(timer)
        if (error) reject(new Error(error.message))
        else resolve(result)
      })
      socket.send(JSON.stringify({ id: mine, method, params }))
    })

  const evaluate = async <T>(expression: string): Promise<T> => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true })
    if (exceptionDetails) throw new Error(exceptionDetails.text)
    return result.value as T
  }

  /** 보이는 버튼·선택 칸을 글자로 찾아 마우스로 누른다 */
  const click = async (text: string, selector = 'button,[role=radio],label'): Promise<void> => {
    const at = await until(
      () =>
        evaluate<{ x: number; y: number } | null>(`(() => {
          const found = [...document.querySelectorAll(${JSON.stringify(selector)})].find((el) =>
            el.textContent.trim().startsWith(${JSON.stringify(text)}) && !el.disabled && el.getClientRects().length > 0)
          if (!found) return null
          found.scrollIntoView({ block: 'center' })
          const box = found.getBoundingClientRect()
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        })()`),
      `누를 것 "${text}"`
    )
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 })
  }

  /** 입력칸을 비우고 적는다 */
  const fill = async (selector: string, value: string): Promise<void> => {
    await until(() => evaluate<boolean>(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.focus(); el.select(); return true })()`), selector)
    await send('Input.insertText', { text: value })
    // 글이 다른 칸으로 갔으면 여기서 말한다. 뒤의 단계에서 실패하면 까닭을 찾기 어렵다. 비밀번호는 길이만
    const got = await evaluate<{ secret: boolean; value: string; focused: string; text: string }>(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)}), now = document.activeElement
      const secret = el.type === 'password' || now?.type === 'password'
      const show = (text) => secret ? String((text ?? '').length) + '글자' : JSON.stringify(text ?? '')
      return { secret, value: el.value, text: show(el.value), focused: (now?.closest('[data-field]')?.dataset.field ?? now?.tagName) + ' 칸에 ' + show(now?.value) }
    })()`)
    if (got.value !== value) {
      const wanted = got.secret ? `${value.length}글자` : JSON.stringify(value)
      throw new Error(`${selector}에 ${wanted}를 적었는데 그 칸은 ${got.text}이고, 포커스는 ${got.focused}이에요`)
    }
  }

  const has = (text: string): Promise<boolean> => evaluate(`document.body.innerText.includes(${JSON.stringify(text)})`)
  const see = (text: string, ms?: number): Promise<boolean> => until(() => has(text), `화면의 "${text}"`, ms)

  return { send, evaluate, click, fill, has, see, close: () => socket.close() }
}

export type Page = Awaited<ReturnType<typeof attach>>
