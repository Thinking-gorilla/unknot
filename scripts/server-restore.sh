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

passphrase() { grep -E '^BACKUP_PASSPHRASE=' .env.server | cut -d= -f2-; }

decrypt() {
  if [[ "$dump" == *.enc ]]; then
    BACKUP_PASSPHRASE="$(passphrase)" \
      openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$dump"
  else
    cat "$dump"   # 암호화 전에 만든 옛 덤프
  fi
}

# ── DB를 건드리기 전에 백업 파일부터 확인한다 ──────────────────────────
# 1) 무결성 표(<파일>.hmac)가 있으면 암호문 전체를 대조한다. 한 바이트라도 바뀌었거나 잘렸으면 멈춘다.
verified=no
if [[ "$dump" == *.enc && -f "$dump.hmac" ]]; then
  read -r tag version kdf iter salt mac < "$dump.hmac" || true
  if [ "$tag" != "unknot-backup-mac" ] || [ "$version" != "v1" ] || [ "$kdf" != "pbkdf2-sha256" ] \
    || ! [[ "$iter" =~ ^[0-9]+$ && "$salt" =~ ^[0-9a-fA-F]{16}$ && "$mac" =~ ^[0-9a-f]{64}$ ]]; then
    echo "무결성 표를 읽을 수 없습니다: $dump.hmac" >&2
    exit 1
  fi
  # 아래 두 줄이 실패해도 바로 끝내지 않고(|| true) 다음 비교에서 까닭을 알리며 멈춘다.
  key="$(BACKUP_PASSPHRASE="$(passphrase)" openssl enc -aes-256-cbc -pbkdf2 -iter "$iter" -S "$salt" -pass env:BACKUP_PASSPHRASE -P | sed -n 's/^key=//p' || true)"
  actual="$([ -n "$key" ] && openssl dgst -sha256 -mac HMAC -macopt "hexkey:$key" -r "$dump" | cut -d' ' -f1 || true)"
  if [ -z "$key" ] || [ "$actual" != "$mac" ]; then
    echo "백업 파일이 무결성 표와 맞지 않습니다. 파일이 바뀌었거나 잘렸거나, BACKUP_PASSPHRASE 가 백업할 때와 다릅니다." >&2
    echo "DB는 건드리지 않았습니다." >&2
    exit 1
  fi
  verified=yes
  echo "무결성 확인: 백업 파일이 만든 그대로입니다."
fi

read -r -p "지금 DB를 $dump 내용으로 바꿉니다. 계속할까요? (yes) " answer
[ "$answer" = "yes" ] || { echo "취소했습니다."; exit 1; }
if [ "$verified" != "yes" ]; then
  # 무결성 표를 만들기 전의 백업, 표 없이 복사해 온 백업, 암호화하지 않은 옛 덤프. 복원은 되지만 바뀌지 않았다는 보장이 없다.
  echo "이 백업에는 무결성 표($dump.hmac)가 없습니다. 파일이 바뀌지 않았는지 확인할 수 없습니다."
  read -r -p "믿을 수 있는 곳에 보관한 파일이 맞습니까? 그래도 복원할까요? (yes) " answer
  [ "$answer" = "yes" ] || { echo "취소했습니다."; exit 1; }
fi

# 2) 끝까지 풀어 본다. 문구가 틀리거나 파일이 중간에 끊겼으면 여기서 멈춘다.
#    앞 5바이트만 읽고 끊으면 덤프가 클 때 푸는 쪽이 오류로 끝나므로(pipefail) 나머지도 모두 읽어 버린다.
header="$(decrypt | { head -c 5; cat > /dev/null; })" \
  || { echo "백업을 풀 수 없습니다. BACKUP_PASSPHRASE 와 파일을 확인하세요. DB는 건드리지 않았습니다." >&2; exit 1; }
[ "$header" = "PGDMP" ] || { echo "PostgreSQL 덤프가 아닙니다. DB는 건드리지 않았습니다." >&2; exit 1; }

# 3) 이 서버의 pg_restore 가 덤프의 목차를 읽을 수 있는지 본다(다른 버전으로 만든 덤프, 깨진 목차).
decrypt | "${compose[@]}" exec -T postgres sh -c 'pg_restore --list > /dev/null; status=$?; cat > /dev/null; exit $status' \
  || { echo "덤프의 목차를 읽을 수 없습니다. DB는 건드리지 않았습니다." >&2; exit 1; }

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
