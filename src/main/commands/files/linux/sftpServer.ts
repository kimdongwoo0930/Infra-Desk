/** 리눅스 배포판의 sftp-server 자리. 앞의 것부터 본다 */
export const LINUX_SFTP_SERVERS = [
  // 데비안, 우분투
  '/usr/lib/openssh/sftp-server',
  // RHEL, Rocky, Fedora (openssh.spec의 --libexecdir)
  '/usr/libexec/openssh/sftp-server',
  // Alpine(openssh APKBUILD), Arch, 옛 openSUSE
  '/usr/lib/ssh/sftp-server',
  // openSUSE Tumbleweed
  '/usr/libexec/ssh/sftp-server'
] as const
