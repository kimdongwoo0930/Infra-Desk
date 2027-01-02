#!/bin/sh
# server.sh 다음에 컨테이너 안에서 root로. 배포판의 docker 클라이언트를 깔고 docker 그룹의 계정(iddocker)을 만든다.
# 데몬은 깔아도 띄우지 않는다: 붙는 곳은 러너에서 연결한 /var/run/docker.sock이다. $1: 공개 키
set -eu
. /etc/os-release
case $ID in
  ubuntu | debian)
    export DEBIAN_FRONTEND=noninteractive
    apt-get install -y -qq docker.io >/dev/null
    # compose v2 플러그인. 저장소에 없는 배포판(debian:12는 v1뿐)은 "compose v2가 없어요"를 본다
    apt-get install -y -qq docker-compose-v2 >/dev/null 2>&1 || echo 'compose v2 없음'
    apt-get install -y -qq docker-buildx >/dev/null 2>&1 || echo 'buildx 없음'
    ;;
  rocky)
    # 기본 저장소에 docker가 없다
    dnf install -y -q dnf-plugins-core >/dev/null
    dnf config-manager --add-repo https://download.docker.com/linux/centos/docker-ce.repo >/dev/null
    dnf install -y -q docker-ce-cli docker-compose-plugin docker-buildx-plugin >/dev/null
    ;;
  fedora)
    dnf install -y -q docker-cli >/dev/null || dnf install -y -q moby-engine >/dev/null
    dnf install -y -q docker-compose >/dev/null || echo 'compose v2 없음'
    dnf install -y -q docker-buildx >/dev/null 2>&1 || echo 'buildx 없음'
    ;;
  alpine) apk add -q docker-cli docker-cli-compose docker-cli-buildx ;;
esac
# 러너의 docker 그룹과 같은 번호의 그룹. 그 번호가 이미 있으면 그 그룹
gid=$(stat -c %g /var/run/docker.sock)
group=$(awk -F: -v g="$gid" '$3 == g { print $1; exit }' /etc/group)
if [ -z "$group" ]; then
  group=idrsock
  if [ "$ID" = alpine ]; then addgroup -g "$gid" "$group"; else groupadd -g "$gid" "$group"; fi
fi
if [ "$ID" = alpine ]; then
  adduser -D -s /bin/sh iddocker
  addgroup iddocker "$group"
else
  useradd -m -s /bin/sh -G "$group" iddocker
fi
# 잠긴 계정이면 sshd가 키도 받지 않는다(alpine)
printf 'iddocker:%s\n' "$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')" | chpasswd
home=$(eval "echo ~iddocker")
mkdir -p "$home/.ssh"
cp "$1" "$home/.ssh/authorized_keys"
chown -R iddocker "$home/.ssh"
chmod 700 "$home/.ssh"
chmod 600 "$home/.ssh/authorized_keys"
command -v docker
docker --version
docker compose version 2>/dev/null || true
