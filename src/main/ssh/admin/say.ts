// sudo가 안 된 까닭을 사용자에게 하는 말. 비밀번호 창에 뜬다(열린 포트의 이름 보기와 컨테이너가 같이 쓴다)
import { SudoError } from './sudo'

export const SUDO_SLOW = '서버가 제때 답하지 않아서 확인하지 못했어요. 다시 해 주세요'

export const sudoMessage = (error: unknown): string =>
  !(error instanceof SudoError)
    ? SUDO_SLOW
    : error.kind === 'wrong' || error.kind === 'need-password'
      ? '비밀번호가 틀렸거나 sudo를 쓸 수 없는 계정이에요'
      : error.kind === 'unusable'
        ? '이 서버의 sudo는 앱에서 쓸 수 없어요'
        : SUDO_SLOW
