// 리눅스(busybox 포함)의 느린 읽기: 디스크의 크기와 inode.
// df는 쓰지 않는다. busybox와 GNU의 df는 경로를 줘도 마운트를 모두 stat해서, 멈춘 NFS가 있으면 매달린다.
// 그래서 /proc/self/mountinfo에서 고른 로컬 마운트에만 stat -f를 한다

import { mountsReadMax } from '../../../config/monitoring'

/** 디스크에 있는 파일 시스템. 모르는 종류는 건드리지 않는다(네트워크일 수 있다) */
const LOCAL = 'ext2|ext3|ext4|xfs|btrfs|zfs|f2fs|jfs|reiserfs|vfat|exfat|ntfs|ntfs3|fuseblk|bcachefs|nilfs2|ubifs|hfsplus'
/** 그 아래의 경로를 지나가기만 해도 매달릴 수 있는 것 */
const NETWORK = 'nfs*|cifs|smb*|fuse|fuse.*|9p|ceph*|glusterfs|lustre|afs|ncpfs|davfs'
export const MOUNTINFO = '/proc/self/mountinfo'

/** mountinfo의 한 줄: 번호 부모 장치 뿌리 마운트 옵션 [...] - 종류 원본 옵션. 이름의 빈칸·줄바꿈은 \040처럼 적혀 있다 */
const READ = 'while read -r a b dev c mnt opts rest; do type=${rest#*- }; type=${type%% *}'

/** \040 같은 것을 되돌린 경로를 p에. printf가 읽게 %는 %%로 */
const DECODE = [
  'f=""; r=$mnt',
  'while :; do case $r in *%*) f="$f${r%%%*}%%"; r=${r#*%};; *) break;; esac; done',
  'p=$(printf "$f$r"; echo .); p=${p%.}'
].join('; ')

export const SLOW: readonly string[] = [
  // 이름의 * ? 가 파일 이름으로 풀리지 않게
  'set -f; nets=""; seen=""; n=0',
  // 네트워크 마운트를 먼저 모두 모은다. 로컬 마운트 위에 나중에 붙었을 수 있다
  `${READ}; case $type in ${NETWORK}) nets="$nets $mnt";; esac; done < ${MOUNTINFO}`,
  [
    READ,
    // overlay는 서버 자체가 컨테이너일 때의 "/"만
    `case $type in ${LOCAL}) ;; overlay) [ "$mnt" = / ] || continue;; *) continue;; esac`,
    'case ,$opts, in *,ro,*) continue;; esac',
    // 같은 장치를 또 붙인 것(bind, btrfs의 하위 볼륨)
    'case " $seen " in *" $dev "*) continue;; esac',
    'for x in $nets; do case $mnt/ in "${x%/}"/*) continue 2;; esac; done',
    DECODE,
    // 파일 하나만 붙인 것(컨테이너의 /etc/hosts 등)은 디스크가 아니다
    '[ -d "$p" ] || continue',
    'seen="$seen $dev"',
    `[ $n -lt ${mountsReadMax} ] || break; n=$((n+1))`,
    'v=$(stat -f -c "%s %S %b %f %a %c %d" "$p" 2>/dev/null) || v=""',
    'printf "%s" "fs $type $mnt $v"; echo',
    `done < ${MOUNTINFO}`
  ].join('; ')
]
