// OS 이름과, OS마다 다른 화면 글. 맥의 글이 기준이고 다른 OS에서는 사실대로 바꾼다
export type Os = 'mac' | 'windows' | 'linux'

export function osTextFor(os: Os) {
  const mac = os === 'mac'
  return {
    /** 시작 화면의 안내 */
    secretsNote: mac
      ? '비밀번호와 키 암호는 macOS 키체인에만 저장해요.'
      : '비밀번호와 키 암호는 이 PC에 암호화해서만 저장해요.',
    savePassphrase: mac ? '키체인에 저장' : '이 PC에 암호화해서 저장',
    /** 키 목록의 "키 암호" 칸 */
    savedPassphrase: mac ? '키체인' : '암호화해서 저장',
    keyListNote: mac
      ? '키 내용은 복사하지 않고 경로만 기억해요. 키 암호는 키체인에 저장할지 고를 수 있어요'
      : '키 내용은 복사하지 않고 경로만 기억해요. 키 암호는 이 PC에 암호화해서 저장할지 고를 수 있어요',
    savedSecrets: mac ? '키체인에 저장한 항목' : '암호화해서 저장한 항목',
    clearSecrets: mac
      ? '키체인에 저장한 비밀번호와 키 암호를 지워요. 되돌릴 수 없어요.'
      : '이 PC에 암호화해서 저장한 비밀번호와 키 암호를 지워요. 되돌릴 수 없어요.'
  }
}
