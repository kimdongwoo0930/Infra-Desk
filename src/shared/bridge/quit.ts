// 저장 안 한 파일이 있는 채로 끄거나 창을 닫으려 할 때 화면과 main이 주고받는 것

export type QuitReason = 'quit' | 'close'

/** seen: 물음을 받았다(화면이 살아 있다). proceed: 꺼도 된다 */
export type QuitAnswer = 'seen' | 'cancel' | 'proceed'
