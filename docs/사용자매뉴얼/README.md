# unknot 사용자 매뉴얼

처음 쓰는 사람을 위한 화면 중심 사용 안내서입니다. 실제 화면을 캡처해 번호 상자를 붙이고, 같은 번호로 설명합니다.

## 여는 방법

- **앱에서**: 로그인한 뒤 위쪽 오른쪽 **?(사용 안내서)** 버튼을 누르면 새 탭에서 `/manual/index.html` 이 열립니다. 로그인하지 않은 사람이 `/manual/…` 주소를 열면 로그인 화면으로 가고, 로그인한 뒤 보던 페이지로 돌아옵니다.
- **파일로**: `index.html` 을 브라우저로 열어도 됩니다. 서버 없이 동작합니다.

앱은 이 폴더를 `src/app/manual/[[...path]]/route.ts` 에서 로그인을 확인한 뒤 읽어 내보냅니다. `public/` 에 두지 않는 까닭은 그곳 파일은 누구나 열 수 있기 때문입니다. 내보내는 것은 `.html`, `.css`, `.js`, 그림 파일뿐이고 `_src/` 와 이 README 는 내보내지 않으며 배포 묶음에도 넣지 않습니다(`next.config.ts` 의 `outputFileTracingIncludes`/`Excludes`, `.dockerignore`).

## 구성

| 파일 | 내용 |
|---|---|
| `index.html` | 시작 화면. 요청 한 건의 다섯 단계 흐름 지도, 역할별 읽는 순서 |
| `overview.html` | 시스템 개요. 역할, 큰 그림, 티켓 상태, 낱말 풀이 |
| `launch.html` | 도입하고 활용하기. 활용 사례, 역할 분담, 출시까지 여섯 단계, 운영 리듬, 출시 전 확인 (운영 책임자) |
| `lessons/01-login.html` | 1장 로그인하고 내 계정 관리하기 (모든 사용자) |
| `lessons/02-request.html` | 2장 요청 등록하기 (고객) |
| `lessons/03-follow.html` | 3장 진행 확인하고 해결 확인하기 (고객) |
| `lessons/04-dashboard.html` | 4장 운영 현황으로 오늘 할 일 파악하기 (담당자) |
| `lessons/05-triage.html` | 5장 티켓 받아서 분류하고 배정하기 (담당자) |
| `lessons/06-handle.html` | 6장 답변하고 해결까지 처리하기 (담당자) |
| `lessons/07-projects.html` | 7장 프로젝트와 작업 관리하기 (담당자) |
| `lessons/08-problems-knowledge.html` | 8장 문제 관리와 지식 문서 (담당자) |
| `lessons/09-admin-people.html` | 9장 사람과 접수 방식 설정하기 (관리자) |
| `lessons/10-admin-policy.html` | 10장 시간 기준, 정책, 운영 점검 (관리자) |
| `images/` | 번호 상자를 그린 화면 캡처 49장 |
| `assets/` | 공통 스타일(`manual.css`)과 확대 보기·흐름 지도 스크립트(`manual.js`) |
| `_src/` | 페이지 생성기와 본문 내용 |

## 고치는 방법

HTML 을 직접 고치지 말고 `_src/` 의 내용을 고친 뒤 다시 만듭니다.

```bash
node docs/사용자매뉴얼/_src/build.mjs
```

- 강의 본문: `_src/lessons.mjs`(1~3장), `_src/lessons-staff.mjs`(4~10장)
- 시작 화면·시스템 개요: `_src/pages.mjs`
- 도입하고 활용하기: `_src/launch.mjs`
- 공통 틀(머리 메뉴, 캡처, 번호 설명): `_src/helpers.mjs`

캡처 속 번호와 바로 아래 `points([...])` 목록의 순서가 같아야 합니다. 화면이 바뀌어 캡처를 다시 찍으면 번호 상자 위치와 설명 순서를 함께 확인하세요.

## 화면 캡처 기준

- 2026-12-11 기준 화면입니다. 화면 폭 1440px, 2배 해상도로 찍었습니다.
- 화면 속 회사·사람·티켓은 연습용 예시 자료입니다(한빛상사, 누리물산, TKT-1~9 등).
- 공개 문의 양식 캡처에는 자동 등록 방지 확인 상자가 없습니다(개발 환경). 본문은 운영 화면 기준으로 ‘확인 상자가 나오면 확인 후 접수’라고 설명합니다.
