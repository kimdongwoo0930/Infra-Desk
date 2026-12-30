// macOS의 느린 읽기: 디스크의 크기와 inode. df -l은 네트워크 드라이브를 읽지 않는다.
// mount는 읽기 전용(dmg)인지 보려고
export const SLOW: readonly string[] = ['echo @@mount', 'mount', 'echo @@df', 'df -i -k -l']
