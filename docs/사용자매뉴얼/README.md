# unknot 사용자 매뉴얼

처음 쓰는 사람을 위한 화면 중심 사용 안내서입니다. 기본 업무는 실제 화면에 번호를 붙여 설명합니다. 최근 추가된 운영 기능은 현재 메뉴 이름과 업무 절차를 따라가며 익힙니다.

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
| `pamphlet.html` | 앱 출시 흐름 팸플릿(A4 8쪽). 1~2쪽은 프로젝트 등록 → 개발 → 수정 → 테스트 → 배포 → 고객 문의 요약, 3~8쪽은 단계마다 실제 화면과 번호별 설명. 화면에서 **인쇄하기**를 누르면 그대로 인쇄됩니다 |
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
| `lessons/11-releases.html` | 11장 저장소별 릴리스와 배포 관리하기 |
| `lessons/12-reports.html` | 12장 서비스 리포트로 기간별 성과 확인하기 |
| `lessons/13-reply-templates.html` | 13장 답변 템플릿으로 반복 안내 작성하기 |
| `lessons/14-notification-channels.html` | 14장 외부 알림 채널 구성하고 발송 확인하기 |
| `lessons/15-test-environment.html` | 15장 로컬 시험 환경으로 설정과 업무 흐름 연습하기 |
| `lessons/16-work-channels.html` | 16장 내부 알림 채널에서 운영 상황 확인하기 |
| `lessons/17-direct-messages.html` | 17장 DM으로 담당자와 대화하기 |
| `images/` | 번호가 붙은 기본 화면과 최근 기능의 화면 캡처. `images/pamphlet/`에는 팸플릿 단계별 화면 16장 |
| `assets/` | 공통 스타일(`manual.css`)과 확대 보기·흐름 지도 스크립트(`manual.js`) |
| `_src/` | 페이지 생성기와 본문 내용 |

## 고치는 방법

HTML 을 직접 고치지 말고 `_src/` 의 내용을 고친 뒤 다시 만듭니다.

```bash
node docs/사용자매뉴얼/_src/build.mjs
```

- 강의 본문: `_src/lessons.mjs`(1~3장), `_src/lessons-staff.mjs`(4~10장), `_src/lessons-recent.mjs`(11~17장)
- 시작 화면·시스템 개요: `_src/pages.mjs`
- 도입하고 활용하기: `_src/launch.mjs`
- 앱 출시 흐름 팸플릿: `_src/pamphlet.mjs` (인쇄 버튼 스크립트는 `assets/pamphlet.js`)
- 공통 틀(머리 메뉴, 캡처, 번호 설명): `_src/helpers.mjs`

캡처 속 번호와 바로 아래 `points([...])` 목록의 순서가 같아야 합니다. 화면이 바뀌어 캡처를 다시 찍으면 번호 상자 위치와 설명 순서를 함께 확인하세요.

## 화면 캡처 기준

- 번호 설명이 붙은 기본 화면과 팸플릿은 2026-12-11 기준입니다. `current-` 캡처 7장은 2026-12-17 독립 로컬 시험 환경에서 찍은 화면입니다. 새 캡처는 테마, 캘린더, 투입시간, 월간 리포트 및 조건부 양식을 보여 줍니다.
- 현재 앱은 로그인 화면에 파란 리본 로고, 로그인 후 짙은 상단 바에 흰색 로고를 표시합니다. 업무 메뉴는 왼쪽에 있습니다. 기존 캡처의 상단 영역과 메뉴 위치는 현재 화면과 다를 수 있습니다.
- 화면 속 회사·사람·티켓은 연습용 예시 자료입니다(한빛상사, 누리물산, TKT-1~9 등).
- 공개 문의 양식 캡처에는 자동 등록 방지 확인 상자가 없습니다(개발 환경). 본문은 운영 화면 기준으로 ‘확인 상자가 나오면 확인 후 접수’라고 설명합니다.
- 팸플릿 단계별 화면(`images/pamphlet/`)은 별도 예시 프로젝트 ‘쇼핑몰 앱 2.0’(누리앱스, 고객사 한빛상사)으로 찍었습니다. GitHub 이관, PR 병합, 자동 검사, 배포 기록은 실제 GitHub 대신 시험용 가짜 GitHub로 만든 기록입니다. 화면 모양과 문구는 실제 앱 그대로입니다.
- 이슈 본문 미리보기에 보이는 `http://localhost:3000` 주소는 운영에서는 실제 서비스 주소로 바뀝니다.
