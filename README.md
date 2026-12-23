# unknot

직원과 고객의 요청을 접수부터 배정, GitHub 개발 이관, 배포 확인, 고객 안내까지 추적하는 헬프데스크입니다.
제품·기능·설계 문서는 [docs/](docs/)에 있습니다. 테이블은 [docs/DB설계서/](docs/DB설계서/), API는 [docs/API명세/](docs/API명세/)에 단계별로 먼저 설계하고 구현합니다. 구현 순서는 [docs/DEVELOPMENT-PLAN.md](docs/DEVELOPMENT-PLAN.md)를 따릅니다.

## 필요한 것

- Node.js 24, pnpm 10
- Docker (로컬 PostgreSQL·메일함·파일 저장소용)

## 처음 실행

```bash
pnpm install
cp .env.example .env
pnpm dev:up       # PostgreSQL, Mailpit(메일함), 파일 저장소 시작 + 버킷 준비
pnpm db:migrate   # 마이그레이션 적용
pnpm db:seed      # 조직 1개, 고객사 2개, 역할별 계정 6개, 공개 양식 2개 (여러 번 실행해도 같음)
```

시드 계정(비밀번호는 모두 `unknot-dev-password-1`, 개발 전용):

| 이메일 | 역할 |
|---|---|
| `admin@unknot.test` | 관리자 |
| `agent@unknot.test` | 담당자 |
| `member@unknot.test` | 직원 요청자 |
| `boss@customer-a.test` | 고객 A의 고객사 관리자 |
| `user@customer-a.test`, `user@customer-b.test` | 고객 |

시드를 쓰지 않고 첫 관리자만 만들려면 `pnpm admin bootstrap`을 실행합니다.

웹과 워커는 별도 프로세스입니다. 터미널 두 개에서 각각 실행합니다.

```bash
pnpm dev          # 웹·API  http://localhost:3000
pnpm dev:worker   # 워커 (큐 작업 처리, 생존 신호 기록)
```

| 주소 | 내용 |
|---|---|
| `http://localhost:3000/login` | 로그인. 로그인하면 역할에 맞는 화면으로 갑니다 |
| `http://localhost:3000/request/support` | 로그인 없는 공개 접수 양식 |
| `http://localhost:3000/api/v1/docs` | 외부용 API 문서(Swagger UI) |
| `http://127.0.0.1:8025` | Mailpit. 초대·비밀번호 재설정 메일이 여기로 옵니다 |

`GET /api/v1/health`가 DB 연결, 워커 생존 신호, 웹과 워커의 코드 버전(`BUILD_ID`) 일치 여부를 알려 줍니다.
워커가 없거나 30초 넘게 신호가 없거나 버전이 다르면 `status`가 `degraded`입니다. DB에 연결하지 못하면 503입니다.

## Docker 시험 환경

`./test-env.sh`를 실행하면 웹·워커, PostgreSQL, Mailpit, 파일 저장소를 띄우고 DB 마이그레이션과 개발용 시드를 준비합니다. 시험 환경은 별도 Docker 프로젝트와 볼륨을 사용합니다.

| 명령 | 동작 |
|---|---|
| `./test-env.sh` | 빌드·시작 및 준비 확인 |
| `./test-env.sh status` | 서비스 상태 보기 |
| `./test-env.sh logs` | 웹·워커 로그 따라가기 |
| `./test-env.sh demo` | 시드 계정과 예시 데이터 넣기 |
| `./test-env.sh stop` | 데이터를 보존하고 종료 |
| `./test-env.sh reset` | 확인 후 시험 DB와 첨부 파일을 지우고 다시 시작 |

기본 주소는 [웹](http://localhost:18080/login)과 [Mailpit](http://127.0.0.1:18025)입니다. 위의 시드 계정으로 로그인할 수 있습니다. 웹 포트는 `UNKNOT_TEST_PORT=18081`, 자동으로 브라우저를 여는 동작은 `UNKNOT_TEST_NO_BROWSER=1`로 설정합니다. 다른 포트 옵션은 `./test-env.sh --help`에서 확인할 수 있습니다.

## 검사

```bash
pnpm lint
pnpm typecheck
pnpm test         # 시험 DB(unknot_test)에 마이그레이션 후 통합 시험
pnpm build
```

시험은 `TEST_DATABASE_URL`의 DB 이름이 `_test`로 끝나지 않으면 시작하지 않습니다. PR에서는 `.github/workflows/ci.yml`이 같은 네 가지를 실행합니다.

## 스키마 변경

`src/server/db/schema.ts`를 고친 뒤 `pnpm db:generate`로 `drizzle/`에 마이그레이션을 만들고 `pnpm db:migrate`로 적용합니다. 만든 마이그레이션 파일은 함께 커밋합니다.

빈 DB에는 `drizzle/0000_initial.sql`이 현재 기준 스키마를 한 번에 설치합니다. 초기 SQL에는 감사·티켓 이력 보호 트리거와 앱 DB 계정 권한이 포함됩니다. 이전 이력으로 운영 중인 DB를 전환할 때는 기존 릴리스의 마이그레이션으로 이 기준 스키마까지 맞춘 뒤 업그레이드합니다.

## 구조

| 위치 | 내용 |
|---|---|
| `src/app` | 화면과 API 라우트 (`/api/v1/...`). 화면은 Carbon 컴포넌트 + Tailwind CSS(`carbon.scss`, `globals.css`) |
| `src/server` | 환경 값, DB 스키마·연결·마이그레이션·시드, 서버 로직 |
| `src/worker` | 워커 진입점과 큐 처리 (pg-boss) |
| `tests/integration` | 실제 PostgreSQL을 쓰는 통합 시험 |
| `drizzle` | 마이그레이션 SQL |
| `public/widget.js` | 고객사 사이트에 넣는 접수 위젯 |
| `docker-compose.yml` | 로컬 PostgreSQL(54329), Mailpit(8025), 파일 저장소 RustFS(9000) |

`pnpm db:down`은 컨테이너만 내리고 데이터는 남깁니다.

## 프로젝트 작업 개발과 QA

[웹에서 내 PC로 개발·QA 실행하기](docs/작업개발.md#웹에서-내-pc로-개발qa-실행하기)에서 로컬 에이전트와 AI 도구를 설정할 수 있습니다.

[원본 이슈 수집부터 AI 코드 분석, PR 검토, 브라우저 시험과 인계까지](docs/작업개발.md)에서 설정과 실행 예시를 확인하세요. [서버와 로컬 MCP 연결](docs/작업개발.md#mcp-연결)에는 클라이언트 등록 예시와 도구 목록이 있습니다.

## 설계 문서

- [사용자 매뉴얼](docs/사용자매뉴얼/README.md)과 [HTML 사용 안내서](docs/사용자매뉴얼/index.html)
- DB 설계: `docs/DB설계서/`
- API 명세: `docs/API명세/01_API명세.md`
- 인프라 설계(운영 환경, 보안, 백업, 배포, 기술 스펙): `docs/인프라설계서/`

## 운영 실행 (집 PC·서버, Docker)

```bash
cp .env.server.example .env.server && chmod 600 .env.server   # 비밀번호 4개, AUTH_SECRET, APP_URL 채우기
pnpm server:up                        # 빌드 + 실행 + 상태 확인 대기
pnpm server:admin bootstrap           # 첫 관리자 만들기
pnpm server:backup                    # 암호화한 DB 백업
```

자세한 내용: `docs/인프라설계서/06_집PC_실행.md`

## 설계 검사

```bash
pnpm check:design   # 설계 스키마가 빈 DB에서 실행되고 테이블 정의서와 컬럼이 같은지
pnpm audit:deps     # 의존성의 높은 등급 취약점
```

주요 결정은 `docs/결정기록.md`에 있습니다.
