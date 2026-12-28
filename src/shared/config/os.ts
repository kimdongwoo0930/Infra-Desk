// OS 이름과, OS마다 다른 화면 글. 맥의 글이 기준이고 다른 OS에서는 사실대로 바꾼다
export type Os = 'mac' | 'windows' | 'linux'

/** "이 Mac" / "이 PC" */
export function computerName(os: Os): string {
  const mac = os === 'mac'
  return mac ? 'Mac' : 'PC'
}

/** "Finder" / "파일 탐색기" */
export function fileManagerName(os: Os): string {
  const mac = os === 'mac'
  return mac ? 'Finder' : os === 'windows' ? '탐색기' : '파일 관리자'
}

/** 받은 것을 보이는 단추 */
export function revealLabel(os: Os): string {
  const mac = os === 'mac'
  return mac ? 'Finder에서 보기' : os === 'windows' ? '탐색기에서 보기' : '폴더에서 보기'
}

export function osTextFor(os: Os, testData = false) {
  const mac = os === 'mac'
  // 시험용 암호화는 비밀을 지키지 못한다. 키체인이라고 말하지 않는다
  if (testData) {
    return {
      secretsNote: '시험용 데이터로 켰어요. 진짜 비밀번호와 키 암호는 넣지 마세요.',
      secretsSilent: '저장한 비밀값을 읽지 못했어요. 답이 없어요',
      secretsSilentHint: '잠시 뒤에 [다시 확인]을 눌러주세요',
      savePassphrase: '시험용 암호화로 저장',
      savedPassphrase: '시험용 암호화',
      passwordHint: '시험용 암호화라 보호되지 않아요. 진짜 비밀번호를 넣지 마세요',
      keyListNote: '키 내용은 복사하지 않고 경로만 기억해요. 키 암호는 시험용 암호화로 저장할지 고를 수 있어요',
      savedSecrets: '시험용 암호화로 저장한 항목',
      clearSecrets: '시험용 암호화로 저장한 비밀번호와 키 암호를 지워요. 되돌릴 수 없어요.'
    }
  }
  return {
    /** 저장한 비밀값을 시간 안에 읽지 못함 */
    secretsSilent: mac ? '이 컴퓨터의 키체인이 답하지 않았어요' : '저장한 비밀값을 읽지 못했어요. 답이 없어요',
    secretsSilentHint: mac ? '키체인 접근을 묻는 창이 떠 있으면 허용한 뒤 [다시 확인]을 눌러주세요' : '잠시 뒤에 [다시 확인]을 눌러주세요',
    /** 시작 화면의 안내 */
    secretsNote: mac
      ? '비밀번호와 키 암호는 macOS 키체인에만 저장해요.'
      : '비밀번호와 키 암호는 이 PC에 암호화해서만 저장해요.',
    savePassphrase: mac ? '키체인에 저장' : '이 PC에 암호화해서 저장',
    passwordHint: `암호화해서 이 ${computerName(os)}에만 저장해요`,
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
