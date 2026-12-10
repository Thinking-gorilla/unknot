#!/usr/bin/env bash
# backups/ 의 백업 하나로 DB를 되돌린다. 지금 DB 내용은 백업 내용으로 바뀐다.
#   scripts/server-restore.sh backups/unknot-20261209-030000.dump.enc
# 복원 뒤에는 웹만 띄우고 워커는 멈춰 둔다. 워커가 돌면 백업 시점에 대기 중이던 메일·외부 작업이 다시 나간다.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
dump="${1:?복원할 백업 파일을 지정하세요}"
[ -f "$dump" ] || { echo "파일이 없습니다: $dump" >&2; exit 1; }
compose=(docker compose -f docker-compose.server.yml --env-file .env.server)

read -r -p "지금 DB를 $dump 내용으로 바꿉니다. 계속할까요? (yes) " answer
[ "$answer" = "yes" ] || { echo "취소했습니다."; exit 1; }

decrypt() {
  if [[ "$dump" == *.enc ]]; then
    BACKUP_PASSPHRASE="$(grep -E '^BACKUP_PASSPHRASE=' .env.server | cut -d= -f2-)" \
      openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$dump"
  else
    cat "$dump"   # 암호화 전에 만든 옛 덤프
  fi
}
# 문구가 틀리면 DB를 건드리기 전에 멈춘다
decrypt | head -c 5 | grep -q '^PGDMP' || { echo "백업을 풀 수 없습니다. BACKUP_PASSPHRASE 를 확인하세요." >&2; exit 1; }

"${compose[@]}" stop web worker
# 작업 큐(pg-boss)의 분할 테이블은 --clean 으로 지울 수 없어, DB를 새로 만들고 빈 DB에 복원한다.
"${compose[@]}" exec -T postgres dropdb -U unknot --force unknot
"${compose[@]}" exec -T postgres createdb -U unknot unknot
decrypt | "${compose[@]}" exec -T postgres pg_restore -U unknot -d unknot --exit-on-error
# 계정 권한과 소유자를 다시 맞춘다
"${compose[@]}" run --rm dbinit
"${compose[@]}" up -d --wait web

cat <<'MSG'
복원했습니다. 워커는 멈춰 둔 상태입니다(상태 확인은 degraded 로 나옵니다).
워커를 켜기 전에 확인할 것:
  1. 백업 시점 이후에 폐기한 토큰·비활성으로 바꾼 계정이 되살아났는지 보고 다시 처리한다.
  2. 대기 중이던 메일·GitHub 작업이 다시 실행돼도 되는지 본다(docs/인프라설계서/03_백업·복원.md 4장).
확인이 끝나면 pnpm server:up 으로 워커를 켭니다.
MSG
