// 앱 창과 켜고 끄는 데 쓰는 숫자

/** 처음 창의 폭과 높이(px) */
export const windowWidthPx = 1440
export const windowHeightPx = 900
/** 창을 줄일 수 있는 끝(px). 줄이면 화면이 겹치거나 잘릴 수 있다 */
export const windowMinWidthPx = 1024
export const windowMinHeightPx = 640
/** 맥의 창 버튼 자리(px). 상단 바 높이에 맞춘 값 */
export const trafficLightPosition = { x: 16, y: 15 }
/** 맥이 아닌 OS의 창 버튼 색. tokens의 상단 바 바탕(surface)과 글자(ink) */
export const titleBarColors = {
  dark: { color: '#1C1C1E', symbolColor: '#EDEDEF' },
  light: { color: '#FFFFFF', symbolColor: '#1B1B1D' }
}
/** 창 버튼의 높이(px). 상단 바 높이에서 아래 선 1px을 뺀 값 */
export const titleBarOverlayHeightPx = 43
/** 보안. 화면의 CSP nonce 길이(byte). 줄이면 추측하기 쉬워진다 */
export const cspNonceBytes = 16
/** 개발 때 부모 프로세스(개발 서버)가 살아 있는지 보는 간격(ms) */
export const parentCheckMs = 200
/** 보안. 키나 마우스를 누른 뒤 이 시간(ms) 안의 붙여넣기 요청만 받는다. 화면이 바빠 늦게 올 수 있어 넉넉히 */
export const pasteAfterInputMs = 2000

/** 화면의 모양(고른 서버, 탭, 펼친 폴더)이 바뀐 뒤 파일에 적기까지(ms). 늘리면 덜 쓰지만 앱이 갑자기 죽으면 그만큼의 것이 안 돌아온다 */
export const screenWriteDelayMs = 1000

/** 끄기 전에 물었는데 화면이 이 안에 답이 없으면 OS의 창으로 묻는다 */
export const quitSilentMs = 3000

/** [전송 끝나면 끄기]로 기다릴 때 끝났는지 보는 간격(ms). 늘리면 다 끝난 뒤 꺼지기까지 그만큼 늦다 */
export const quitDrainPollMs = 500

/** 화면이 알려 주는 저장 안 한 파일 이름의 수. 열 수 있는 파일 탭보다 넉넉히 */
export const unsavedNamesMax = 1000
