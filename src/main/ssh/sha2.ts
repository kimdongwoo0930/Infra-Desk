/** RSA 키는 SHA-2로만 서명한다. SHA-1(ssh-rsa)은 지금의 OpenSSH도 쓰지 않는다 */
export const sha2Only = (keyType: string, hash: string | undefined): boolean =>
  keyType !== 'ssh-rsa' || hash === 'sha256' || hash === 'sha512'
