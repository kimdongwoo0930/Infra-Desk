// 서버에 다른 길로 들어가서 사용자가 직접 치는 명령. 앱은 보내지 않는다

/** 지문을 직접 볼 때 서버에서 여는 파일. 종류는 "ED25519", "ECDSA P-256", "RSA 3072" 모양 */
const hostKeyFile = (type: string): string =>
  `/etc/ssh/ssh_host_${type.startsWith('RSA') ? 'rsa' : type.startsWith('ECDSA') ? 'ecdsa' : 'ed25519'}_key.pub`

export const fingerprintCommand = (type: string): string => `ssh-keygen -lf ${hostKeyFile(type)}`
