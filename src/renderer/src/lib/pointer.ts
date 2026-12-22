// 누르고 떼는 동안에는 화면의 자리가 바뀌면 안 되는 일이 있다
let down = false
window.addEventListener('pointerdown', () => (down = true), true)
for (const type of ['pointerup', 'pointercancel', 'contextmenu']) {
  window.addEventListener(type, () => (down = false), true)
}
// 창이 뒤로 갈 때만. 입력칸의 blur는 누르는 중에 일어난다
window.addEventListener('blur', () => (down = false))

/**
 * 마우스를 누른 채면 누른 것이 처리되기 직전에, 아니면 바로 실행한다.
 * 누른 자리는 이미 정해진 뒤라 아래가 밀려도 그 버튼이 눌린다
 */
export function afterPointer(run: () => void): void {
  if (!down) return run()
  let done = false
  const finish = (): void => {
    if (done) return
    done = true
    window.removeEventListener('click', finish, true)
    window.removeEventListener('pointerup', later, true)
    window.removeEventListener('pointercancel', later, true)
    window.removeEventListener('blur', finish)
    run()
  }
  // 누른 곳 밖에서 떼면 click이 없다
  const later = (): void => void window.setTimeout(finish, 0)
  window.addEventListener('click', finish, true)
  window.addEventListener('pointerup', later, true)
  window.addEventListener('pointercancel', later, true)
  window.addEventListener('blur', finish)
}
