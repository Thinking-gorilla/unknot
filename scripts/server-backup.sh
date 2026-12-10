#!/usr/bin/env bash
# DB 전체를 암호화해 backups/ 에 남긴다(AES-256, 문구는 .env.server 의 BACKUP_PASSPHRASE).
# 매일 실행하고, backups/ 를 PC 밖(외장 디스크·클라우드 드라이브)에도 복사해 둔다. 암호화된 파일만 PC 밖으로 나간다.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
BACKUP_PASSPHRASE="$(grep -E '^BACKUP_PASSPHRASE=' .env.server | cut -d= -f2-)"
[ -n "$BACKUP_PASSPHRASE" ] || { echo ".env.server 에 BACKUP_PASSPHRASE 를 넣어야 백업합니다." >&2; exit 1; }
export BACKUP_PASSPHRASE
mkdir -p backups
file="backups/unknot-$(date +%Y%m%d-%H%M%S).dump.enc"
tmp="$file.partial"
trap 'rm -f "$tmp"' EXIT
docker compose -f docker-compose.server.yml --env-file .env.server exec -T postgres \
  pg_dump -U unknot -d unknot --format=custom \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -out "$tmp"
mv "$tmp" "$file"
echo "백업: $file ($(du -h "$file" | cut -f1))"
# 14일보다 오래된 백업은 지운다
find backups -name 'unknot-*.dump*' -mtime +14 -delete
