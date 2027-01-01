<h1 align="center">
  <img src="design/brand/icon-512.png" width="96" align="center" alt="">
  InfraDesk
</h1>

<p align="center">
  <img alt="platform" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-2563EB">
  <img alt="stack" src="https://img.shields.io/badge/Electron-React%20·%20TypeScript-47848F?logo=electron&logoColor=white">
  <img alt="version" src="https://img.shields.io/badge/version-0.0.6-34D1A6">
</p>

<h3 align="center">내 서버들을 한 화면에서 — SSH 터미널, 파일, 모니터링, Docker까지</h3>

<p align="center">
    서버에 따로 설치할 것 없이 <br>
    SSH 접속만으로(Tailscale도 지원) 터미널·파일·모니터링·컨테이너를 탭으로 열어서 다뤄요.
</p>

<p align="center"><img src="design/screenshots/Main.png" width="900" alt="InfraDesk 메인 화면"></p>

## 기능
- **서버 추가**: 직접 입력, `~/.ssh/config`, Tailscale에서 가져오기. 저장 전에 연결을 단계별로 확인해요
- **터미널**: 서버에 tmux(3.0 이상)가 있으면 연결이 끊겨도 하던 작업이 남아요. 없으면 설치를 도와드려요
- **파일**: SFTP 트리와 편집기, 파일·폴더 다운로드와 끌어다 놓아 업로드(끊기면 이어서), root 소유 파일은 관리자 권한으로 저장
- **모니터링**: 서버에 아무것도 설치하지 않고 CPU·메모리·디스크·네트워크 그래프, 7일 기록
- **컨테이너**: compose 스택별 목록과 판 보기, 실시간 로그, compose 재배포
- 다크·라이트 테마, ⌘K 빠른 찾기, 탭 나눠 보기, 앱 안에서 업데이트

## 지금 되는 것
아직 만드는 중이에요. 위 기능 가운데 지금은 이만큼 돼요.

- 서버 추가: 직접 입력, `~/.ssh/config`와 Tailscale에서 가져오기 (config는 읽기만 해요)
- 터미널: 탭을 여러 개 써요. 서버에 tmux(3.0 이상)가 있으면 끊기거나 앱을 껐다 켜도 [다시 연결]로 이어지고, 없으면 [tmux 설치]를 권해요
- 파일: 서버의 폴더를 트리로 보고, 편집기에서 고쳐 저장해요. 만들기·이름 바꾸기·복사·삭제가 되고, 내 권한으로 안 되면 물어본 뒤 관리자 권한으로 해요. 파일과 폴더를 업로드·다운로드하고, 끊기면 옮긴 데부터 이어서 해요
- 모니터링: 개요·홈(카드나 표)·모니터링 탭에서 CPU·메모리·디스크·네트워크를 그래프로 보고, 많이 쓰는 프로그램과 열린 포트를 봐요. 문제가 있으면 "확인할 것"에 알려 주고, 값은 7일 동안 기록해요
- 컨테이너: Docker 컨테이너를 compose 스택별로 목록이나 카드로 보고, 실시간 로그·시작·정지·재시작·셸·삭제와 compose 재배포를 해요. 토큰·비밀번호 같은 환경변수는 확인한 뒤에만 보여요
- 서버 편집·삭제, 그룹, 키 목록(파일 확인·이름 바꾸기·빼기), 설정, 다크·라이트
- 앱을 켜면 저장한 서버에 저절로 연결하고, 끊기면 다시 연결해요
- 연결 확인: 비밀번호, 키 파일, ssh-agent, Tailscale SSH로 로그인해 보고 서버의 OS와 업타임을 읽어요. 지문이 바뀌면 연결을 막아요

## 설치
맥(Apple 칩)은 `.dmg`, Windows(x64)는 `.exe`를 [Releases](https://github.com/kimdongwoo0930/infra-desk/releases)에서 받아요. 코드 서명을 하지 않아서 처음에는 경고가 떠요.

- 맥: 앱을 Applications로 옮겨 한 번 연 뒤, 시스템 설정 → 개인정보 보호 및 보안 → [그래도 열기]
- Windows: 경고 창에서 [추가 정보] → [실행]. 관리자 권한 없이 설치돼요
- 맥의 Applications에 예전 `InfraDesk.app`이 있으면 Finder가 어떻게 할지 물어요. 예전 앱도 계속 쓰려면 [둘 다 유지]를 고르세요

## 스택
| 부분 | 기술 |
|---|---|
| 앱 | ![Electron](https://img.shields.io/badge/Electron-47848F?logo=electron&logoColor=white) ![electron-vite](https://img.shields.io/badge/electron--vite-646CFF?logo=vite&logoColor=white) |
| 화면 | ![React](https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB) ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white) ![Tailwind CSS](https://img.shields.io/badge/Tailwind%20CSS-06B6D4?logo=tailwindcss&logoColor=white) ![zustand](https://img.shields.io/badge/zustand-443E38) |
| 터미널 | ![xterm.js](https://img.shields.io/badge/xterm.js-333333) |
| 편집기 | ![Monaco](https://img.shields.io/badge/Monaco-0078D4?logo=visualstudiocode&logoColor=white) |
| SSH · SFTP | ![ssh2](https://img.shields.io/badge/ssh2-333333) |
| 비밀값 보관 | ![safeStorage](https://img.shields.io/badge/safeStorage-47848F?logo=electron&logoColor=white) ![macOS Keychain](https://img.shields.io/badge/macOS%20Keychain-000000?logo=apple&logoColor=white) ![Windows DPAPI](https://img.shields.io/badge/Windows%20DPAPI-0078D4) |
| 컨테이너 판 보기 | ![React Flow](https://img.shields.io/badge/React%20Flow-FF0072) |
| 배포 | ![electron-builder](https://img.shields.io/badge/electron--builder-47848F?logo=electron&logoColor=white) ![GitHub Actions](https://img.shields.io/badge/GitHub%20Actions-2088FF?logo=githubactions&logoColor=white) |

## 개발
Node 22.18 이상(23은 23.6 이상), npm 11.16 이상이 필요해요. 그보다 낮으면 설치가 멈춰요 (의존성의 설치 스크립트를 막는 설정이 옛 npm에서는 무시돼서요).

평소 쓰는 데이터를 건드리지 않고 켜려면 데이터 폴더를 절대 경로로 정해요: `INFRADESK_DATA_DIR=/tmp/infradesk-data npm run dev` (패키징한 앱은 이 값을 무시해요)

- `npm run dev`: 실제 저장 기능으로 켜요. 데이터 폴더는 `InfraDesk-App-dev`라 설치한 앱(`InfraDesk-App`)과 따로예요. `npm run dev:mock`: 예시 데이터로 화면만 봐요 (데이터 폴더도 따로예요)
- `npm start`: 빌드한 뒤 켜요. 코드를 고쳐도 화면이 새로 고쳐지지 않아서 써 볼 때 좋아요. 데이터 폴더는 `npm run dev`와 같아서 `npm run dev`를 끄고 켜요(같이 켜면 나중 것은 바로 꺼져요)
- 개발 서버 주소는 `127.0.0.1:5373`(dev), `127.0.0.1:5374`(dev:mock)라 둘을 같이 켤 수 있어요. `INFRADESK_DATA_DIR`을 정하면 5273, 5274예요. 그 포트를 이미 누가 쓰고 있으면 `Port … is already in use`가 나오고 켜지지 않아요. 개발 서버가 꺼지면 앱도 꺼져요
- `npm test`: main 코드 테스트. 임시 폴더만 써요
- `npm run dist:mac` / `npm run dist:win`: `dist/`에 설치 파일을 만들어요. 만든 앱은 평소 데이터와 키체인을 써요
- `INFRADESK_HOME_DIR=/tmp/infradesk-home`: `~`가 가리키는 곳을 바꿔요. 연습용 키로 시험할 때 써요
- `INFRADESK_DATA_DIR`을 정해 켜면 비밀값은 키체인 대신 시험용 암호화를 써요. **보호되지 않으니 진짜 비밀번호와 키 암호는 넣지 마세요.** 평소 데이터 폴더는 이 방식으로 켤 수 없어요

## 폴더
| 경로 | 내용 |
|---|---|
| `docs` | 기능별 문서 |
| `CHANGELOG.md` | 변경 내역 |
