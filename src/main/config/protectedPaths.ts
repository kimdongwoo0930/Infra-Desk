// 관리자 권한이거나 root로 로그인했을 때 앱에서 지우지 않는 곳. 모두 소문자이고, 진짜 경로를 소문자로 바꿔 견준다

/** 그 자신과 아래 모두. 지우면 서버가 켜지지 않는다 */
export const PROTECTED_TREES = ['/usr', '/bin', '/sbin', '/boot', '/dev', '/proc', '/sys', '/run', '/system', '/private/var/db'] as const

/** /lib, /lib64처럼 이렇게 시작하는 / 바로 아래의 것과 그 안 */
export const PROTECTED_TOP_PREFIX = '/lib'

/** 위의 것 안이어도 지울 수 있다(직접 설치한 것) */
export const PROTECTED_EXCEPT = '/usr/local/'

/** 그 자신과 아래 모두. 지우면 다시 로그인하지 못한다. 맥의 /etc는 /private/etc */
export const PROTECTED_LOGIN = ['passwd', 'shadow', 'group', 'gshadow', 'sudoers', 'sudoers.d', 'ssh', 'pam.d', 'fstab', 'crypttab', 'inittab', 'authselect'].flatMap((name) => [`/etc/${name}`, `/private/etc/${name}`])

/** 그 자신만. 안의 것(직접 만든 서비스 파일 같은 것)은 지울 수 있다 */
export const PROTECTED_SELF = ['systemd', 'systemd/system', 'netplan', 'network', 'networkmanager', 'sysconfig', 'security', 'selinux', 'init.d', 'runlevels'].map((name) => `/etc/${name}`)

/** 로그인 폴더 바로 아래의 이 둘은 지우면 키로 다시 들어가지 못한다. 그 안의 다른 파일은 된다 */
export const PROTECTED_KEYS = ['.ssh', '.ssh/authorized_keys'] as const

/** 사용자의 로그인 폴더가 모이는 곳. 바로 아래(로그인 폴더 자체)는 지우지 않고 그 안의 것은 된다 */
export const PROTECTED_HOME_PARENTS = ['/home', '/users'] as const
export const PROTECTED_HOMES = ['/root', '/private/var/root'] as const
