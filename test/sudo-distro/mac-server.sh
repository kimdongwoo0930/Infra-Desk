#!/bin/bash
# GitHub의 맥 러너에서만. root로. $1: 공개 키, $2: sshd를 둘 폴더, 환경변수 SUDO_PASSWORD
set -eu
[ "${GITHUB_ACTIONS:-}" = true ] || { echo 'GitHub 러너에서만 돌려요' >&2; exit 1; }
dir=$2
mkdir -p "$dir" /private/var/idr-secret /private/var/idr-race
chmod 755 "$dir"
cp "$1" "$dir/authorized_keys"
chmod 644 "$dir/authorized_keys"
for user in idadmin idnopass idplain; do
  extra=
  [ "$user" = idplain ] || extra=-admin
  sysadminctl -addUser "$user" -password "$SUDO_PASSWORD" $extra
  createhomedir -c -u "$user" >/dev/null || true
done
# 앱이 지우지 않는 .ssh와 authorized_keys, 그 안의 지울 수 있는 다른 파일. sshd는 열쇠를 $dir에서 읽어서 따로 만든다
ssh=/Users/idplain/.ssh
mkdir -p "$ssh"
: > "$ssh/authorized_keys"
: > "$ssh/config"
chown -R idplain "$ssh"
chmod 700 "$ssh"
# 러너의 설정이 admin 그룹에 NOPASSWD를 줄 수 있어 뒤에 읽히는 이름으로 덮는다
printf 'idadmin ALL=(ALL) PASSWD: ALL\nidnopass ALL=(ALL) NOPASSWD: ALL\n' > /etc/sudoers.d/zz-infradesk
chmod 440 /etc/sudoers.d/zz-infradesk
chmod 700 /private/var/idr-secret
chown idplain /private/var/idr-race
printf 'victim\n' > /private/var/idr-victim
ssh-keygen -q -t ed25519 -N '' -f "$dir/hostkey"
chmod 644 "$dir/hostkey.pub"
cat > "$dir/sshd_config" <<CONF
Port 2222
ListenAddress 127.0.0.1
HostKey $dir/hostkey
AuthorizedKeysFile $dir/authorized_keys
PasswordAuthentication no
UsePAM no
StrictModes no
PidFile $dir/sshd.pid
Subsystem sftp /usr/libexec/sftp-server
CONF
/usr/sbin/sshd -f "$dir/sshd_config" -E "$dir/sshd.log"
