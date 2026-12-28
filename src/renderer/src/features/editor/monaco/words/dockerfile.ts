// Dockerfile. docs.docker.com/reference/dockerfile/ 의 명령과 자주 쓰는 --플래그
// 적힌 차례로 보여 준다. 자주 쓰는 것이 앞
export const DOCKERFILE = [
  'FROM', 'RUN', 'COPY', 'WORKDIR', 'ENV', 'EXPOSE', 'CMD', 'ENTRYPOINT',
  'LABEL', 'ADD', 'VOLUME', 'USER', 'ARG', 'ONBUILD', 'STOPSIGNAL', 'HEALTHCHECK', 'SHELL', 'MAINTAINER', 'chown',
  'chmod', 'from', 'link', 'mount', 'network', 'platform', 'interval', 'timeout', 'retries', 'start-period'
]
