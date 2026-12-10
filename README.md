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
pnpm db:up        # PostgreSQL 시작 (개발 DB unknot, 시험 DB unknot_test)
pnpm db:migrate   # 마이그레이션 적용
pnpm db:seed      # 운영 조직 1개, 고객사 2개 (여러 번 실행해도 같음)
```

웹과 워커는 별도 프로세스입니다. 터미널 두 개에서 각각 실행합니다.

```bash
pnpm dev          # 웹·API  http://localhost:3000
pnpm dev:worker   # 워커 (큐 작업 처리, 생존 신호 기록)
```

`GET /api/v1/health`가 DB 연결, 워커 생존 신호, 웹과 워커의 코드 버전(`BUILD_ID`) 일치 여부를 알려 줍니다.
워커가 없거나 30초 넘게 신호가 없거나 버전이 다르면 `status`가 `degraded`입니다. DB에 연결하지 못하면 503입니다.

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

## 구조

| 위치 | 내용 |
|---|---|
| `src/app` | 화면과 API 라우트 (`/api/v1/...`). 화면은 Carbon 컴포넌트 + Tailwind CSS(`carbon.scss`, `globals.css`) |
| `src/server` | 환경 값, DB 스키마·연결·마이그레이션·시드, 서버 로직 |
| `src/worker` | 워커 진입점과 큐 처리 (pg-boss) |
| `tests/integration` | 실제 PostgreSQL을 쓰는 통합 시험 |
| `drizzle` | 마이그레이션 SQL |
| `docker-compose.yml` | 로컬 PostgreSQL(54329), Mailpit(8025), MinIO(9000) |

`pnpm db:down`은 컨테이너만 내리고 데이터는 남깁니다.

## 설계 문서

- DB 설계: `docs/DB설계서/`
- API 명세: `docs/API명세/01_API명세.md`
- 인프라 설계(운영 환경, 보안, 백업, 배포, 기술 스펙): `docs/인프라설계서/`

## 운영 실행 (집 PC·서버, Docker)

```bash
cp .env.server.example .env.server && chmod 600 .env.server   # 비밀번호 4개 채우기
pnpm server:up                        # 빌드 + 실행 + 상태 확인 대기
pnpm server:backup                    # 암호화한 DB 백업
```

자세한 내용: `docs/인프라설계서/06_집PC_실행.md`

## 설계 검사

```bash
pnpm check:design   # 설계 스키마가 빈 DB에서 실행되고 테이블 정의서와 컬럼이 같은지
pnpm audit:deps     # 의존성의 높은 등급 취약점
```

주요 결정은 `docs/결정기록.md`에 있습니다.
