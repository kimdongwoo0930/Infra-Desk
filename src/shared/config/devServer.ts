// 개발 서버(`npm run dev`, `npm run dev:mock`)의 주소. 빌드한 앱은 쓰지 않는다

/** 이 PC에서만 열리는 주소 */
export const DEV_HOST = '127.0.0.1'

export interface DevServer {
  port: number
  /** Vite가 미리 묶은 것을 두는 곳. 같이 켠 서버끼리 덮어쓰지 않게 */
  cacheDir: string
}

/**
 * 평소와 예시를 같이 켤 수 있게 포트를 나눈다. 데이터 폴더를 따로 정해 켠 것(session)은 또 따로 둔다.
 * 5173은 다른 프로그램이 자주 쓴다. 포트를 바꾸면 화면의 localStorage도 새로 시작한다
 */
export function devServer(mock: boolean, session: boolean): DevServer {
  const port = (session ? 5273 : 5373) + (mock ? 1 : 0)
  const cacheDir = `node_modules/.vite${session ? '-session' : ''}${mock ? '-mock' : ''}`
  return { port, cacheDir }
}
