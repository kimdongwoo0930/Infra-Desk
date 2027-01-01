#!/bin/sh
# 컨테이너 안에서 root로. $1: 공개 키, 환경변수 SUDO_PASSWORD
set -eu
. /etc/os-release
case $ID in
  ubuntu | debian)
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq openssh-server openssh-sftp-server sudo perl >/dev/null
    if [ "${VERSION_ID:-}" = 26.04 ]; then
      apt-get install -y -qq sudo-rs >/dev/null
      # 기본이 아니면 앞선 PATH에 둔다
      sudo --version 2>&1 | grep -qi sudo-rs || ln -sf /usr/lib/cargo/bin/sudo /usr/local/bin/sudo
    fi
    ;;
  rocky)
    # perl은 있고 Time::HiRes 모듈이 없는 서버. 로그를 덜어 내지 않고 그대로 읽는지 본다(containers.test.ts)
    # 뒤의 둘은 다른 시험의 perl 글이 쓰는 것(mkfifo, 소켓). glob은 perl-interpreter에 따라온다
    dnf install -y -q openssh-server sudo perl-interpreter perl-POSIX perl-Socket passwd >/dev/null
    perl -MFile::Glob -MPOSIX -MSocket -e 1
    perl -MTime::HiRes -e 1 2>/dev/null && echo 'Time::HiRes가 같이 깔렸음' || echo 'Time::HiRes 없음'
    ;;
  fedora) dnf install -y -q openssh-server sudo perl passwd >/dev/null ;;
  alpine) apk add -q openssh-server openssh-sftp-server openssh-keygen sudo perl ;;
esac
# idbind의 로그인 폴더는 두 곳에 붙인 같은 볼륨 안이다(/srv/bind-a와 /srv/bind-b)
mkdir -p /srv/bind-a
for user in idadmin idnopass idplain idbind; do
  at=/home/$user
  [ "$user" != idbind ] || at=/srv/bind-a/me
  if [ "$ID" = alpine ]; then adduser -D -s /bin/sh -h "$at" "$user"; else useradd -m -d "$at" -s /bin/sh "$user"; fi
  printf '%s:%s\n' "$user" "$SUDO_PASSWORD" | chpasswd
  home=$(eval "echo ~$user")
  mkdir -p "$home/.ssh"
  cp "$1" "$home/.ssh/authorized_keys"
  chown -R "$user" "$home/.ssh"
  chmod 700 "$home/.ssh"
  chmod 600 "$home/.ssh/authorized_keys"
done
# root로 로그인한 경우도 본다. 잠긴 계정이면 sshd가 키도 받지 않는다(alpine)
printf 'root:%s\n' "$SUDO_PASSWORD" | chpasswd
mkdir -p /root/.ssh
cp "$1" /root/.ssh/authorized_keys
chmod 700 /root/.ssh
chmod 600 /root/.ssh/authorized_keys
mkdir -p /etc/sudoers.d
# use_pty: 켜져 있으면 sudo가 사이에 pty를 둔다. 그래도 내용이 그대로 와야 한다
printf 'Defaults use_pty\nidadmin ALL=(ALL) ALL\nidnopass ALL=(ALL) NOPASSWD: ALL\n' > /etc/sudoers.d/infradesk
# sudo가 적는 명령 줄에 경로가 없는지 본다. sudo-rs는 logfile을 모른다
: > /var/log/sudo.log
sudo --version 2>&1 | grep -qi sudo-rs || echo 'Defaults logfile=/var/log/sudo.log' >> /etc/sudoers.d/infradesk
chmod 440 /etc/sudoers.d/infradesk
ssh-keygen -A >/dev/null
mkdir -p /run/sshd
mkdir -p /srv/secret /srv/race /small/d
chmod 700 /srv/secret /small/d
chown idplain /srv/race
chmod 755 /srv/race
printf 'victim\n' > /etc/idr-victim
sudo --version 2>&1 | head -1
