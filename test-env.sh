#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

compose=(docker compose --env-file /dev/null -f docker-compose.test-env.yml --project-name unknot-test-env)
health_token=unknot-test-local-health-token

usage() {
  cat <<'EOF'
사용법: ./test-env.sh [start|stop|reset|demo|status|logs]

  start   빌드·시작하고 웹과 워커의 준비 상태 확인 (기본)
  stop    시험 환경 종료, DB와 첨부 파일 보존
  reset   확인 후 시험 DB와 첨부 파일을 지우고 다시 시작
  demo    시드 계정과 예시 데이터 넣기
  status  서비스 상태 보기
  logs    웹·워커 로그 따라가기

환경 변수
  UNKNOT_TEST_PORT          웹 (기본 18080)
  UNKNOT_TEST_DB_PORT       PostgreSQL (기본 55432)
  UNKNOT_TEST_MAIL_PORT     Mailpit 화면 (기본 18025)
  UNKNOT_TEST_STORAGE_PORT  파일 저장소 (기본 19000)
  UNKNOT_TEST_NO_BROWSER=1   자동으로 브라우저 열지 않기
EOF
}

fail() {
  printf '[시험 환경] %s\n' "$*" >&2
  exit 1
}

check_docker() {
  command -v docker >/dev/null 2>&1 || fail "Docker를 설치하세요."
  docker compose version >/dev/null 2>&1 || fail "Docker Compose v2가 필요합니다."
  docker info >/dev/null 2>&1 || fail "Docker를 시작한 뒤 다시 실행하세요."
}

check_port() {
  local service="$1" internal="$2" host="$3" variable="$4" mapping
  [[ "$host" =~ ^[1-9][0-9]{0,4}$ ]] && (( host <= 65535 )) || fail "$variable에는 1~65535 사이의 포트를 입력하세요."
  mapping=$("${compose[@]}" port "$service" "$internal" 2>/dev/null || true)
  if [[ "$mapping" == *":$host" ]]; then return; fi
  if command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"$host" -sTCP:LISTEN >/dev/null 2>&1; then
    fail "${host}번 포트를 다른 프로그램이 사용 중입니다. $variable 값을 바꿔 다시 실행하세요."
  fi
}

diagnostics() {
  "${compose[@]}" ps -a >&2 || true
  "${compose[@]}" logs --tail 25 migrate bucket seed web worker >&2 || true
}

wait_ready() {
  local start=$SECONDS result
  printf '[시험 환경] 웹과 워커가 준비되기를 기다립니다.\n'
  while (( SECONDS - start < 180 )); do
    result=$(curl --max-time 3 -fsS -H "Authorization: Bearer $health_token" "$url/api/v1/health" 2>/dev/null || true)
    if [[ "$result" == *'"status":"ok"'* ]] && curl --max-time 3 -fsS -o /dev/null "$url/login"; then
      return
    fi
    sleep 2
  done
  diagnostics
  fail "3분 안에 웹과 워커가 준비되지 않았습니다."
}

start() {
  check_port web 3000 "$web_port" UNKNOT_TEST_PORT
  check_port postgres 5432 "$db_port" UNKNOT_TEST_DB_PORT
  check_port mailpit 8025 "$mail_port" UNKNOT_TEST_MAIL_PORT
  check_port storage 9000 "$storage_port" UNKNOT_TEST_STORAGE_PORT
  printf '[시험 환경] 이미지를 빌드하고 서비스를 시작합니다.\n'
  "${compose[@]}" build web
  if ! "${compose[@]}" up -d --no-build; then
    diagnostics
    fail "서비스를 시작하지 못했습니다."
  fi
  wait_ready
  cat <<EOF

시험 환경이 준비되었습니다.

  웹            $url/login
  Mailpit       http://127.0.0.1:$mail_port
  PostgreSQL    127.0.0.1:$db_port · unknot_test_env
  시험 관리자    admin@unknot.test / unknot-dev-password-1
  종료           ./test-env.sh stop
EOF
  if [[ -z "${UNKNOT_TEST_NO_BROWSER:-}" ]]; then
    if command -v open >/dev/null 2>&1; then open "$url/login" >/dev/null 2>&1 || true
    elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$url/login" >/dev/null 2>&1 || true
    fi
  fi
}

action="${1:-start}"
case "$action" in
  -h|--help|help) usage; exit 0 ;;
  start|stop|reset|demo|status|logs) ;;
  *) usage >&2; fail "알 수 없는 명령입니다." ;;
esac
[[ $# -le 1 ]] || fail "명령은 하나만 입력하세요."

web_port="${UNKNOT_TEST_PORT:-18080}"
db_port="${UNKNOT_TEST_DB_PORT:-55432}"
mail_port="${UNKNOT_TEST_MAIL_PORT:-18025}"
storage_port="${UNKNOT_TEST_STORAGE_PORT:-19000}"
url="http://localhost:$web_port"

check_docker
case "$action" in
  start) command -v curl >/dev/null 2>&1 || fail "curl이 필요합니다."; start ;;
  stop)
    "${compose[@]}" down
    printf '[시험 환경] 종료했습니다. DB와 첨부 파일을 보존했습니다.\n'
    ;;
  reset)
    command -v curl >/dev/null 2>&1 || fail "curl이 필요합니다."
    if ! read -r -p "시험 DB와 첨부 파일을 삭제한 뒤 다시 시작할까요? [y/N] " answer || [[ ! "$answer" =~ ^[yY]$ ]]; then
      printf '취소했습니다.\n'
      exit 0
    fi
    "${compose[@]}" down --volumes
    start
    ;;
  demo)
    if [[ -z "$("${compose[@]}" ps --status running -q web)" ]]; then fail "먼저 ./test-env.sh를 실행하세요."; fi
    "${compose[@]}" run --rm --no-deps seed
    ;;
  status) "${compose[@]}" ps -a ;;
  logs) "${compose[@]}" logs -f --tail 100 web worker ;;
esac
