// Dockerfile. docs.docker.com/reference/dockerfile/ 의 명령과 자주 쓰는 --플래그
export const DOCKERFILE = [
  'FROM', 'RUN', 'CMD', 'LABEL', 'EXPOSE', 'ENV', 'ADD', 'COPY', 'ENTRYPOINT', 'VOLUME', 'USER', 'WORKDIR',
  'ARG', 'ONBUILD', 'STOPSIGNAL', 'HEALTHCHECK', 'SHELL', 'MAINTAINER',
  'chown', 'chmod', 'from', 'link', 'mount', 'network', 'platform', 'interval', 'timeout', 'retries', 'start-period'
]
