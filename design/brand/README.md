# 앱 아이콘

서버 세 대가 쌓인 모양이에요 (2026-12-10, 캔버스 "앱 아이콘" 시안 A). 앱 상단 바의 서버 로고와 같은 모양이라 앱 안팎이 이어져요. 어두운 둥근 사각형 바탕이라 밝은 바탕, 어두운 바탕 어디서든 보여요. macOS 아이콘 격자(1024 안에 824 둥근 사각형)로 그렸어요.

| 파일 | 쓰는 곳 |
|---|---|
| `icon.svg` | 원본 (64px 이상) |
| `icon-small.svg` | 32px 이하용. 슬롯 선을 빼고 막대와 구멍을 키움 |
| `icon-1024.png` … `icon-64.png` | `icon.svg`에서 뽑은 PNG |
| `icon-32.png`, `icon-16.png` | `icon-small.svg`에서 뽑은 PNG |
| `icon.icns` | macOS 앱 (electron-builder `mac.icon`) |
| `icon.ico` | Windows 앱·설치 프로그램 (`win.icon`, 16~256px) |
| `icon-512.png` | README 머리 |

electron-builder는 기본으로 `build/` 폴더의 `icon.icns`, `icon.ico`, `icon.png`를 찾아요. 앱 레포를 만들 때 이 폴더에서 복사하거나 설정에서 경로를 지정하면 돼요.

다시 만들기: `design/tools/gen_icon.py`의 `icon_a()`(=`icon_final()`), `icon_small()`을 고친 뒤 `python3 gen_icon.py`로 SVG를 만들고 PNG로 렌더링해요.
