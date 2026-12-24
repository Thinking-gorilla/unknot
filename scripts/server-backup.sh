#!/usr/bin/env bash
# DB 전체를 암호화해 backups/ 에 남긴다(AES-256, 문구는 .env.server 의 BACKUP_PASSPHRASE).
# 매일 실행하고, backups/ 를 PC 밖(외장 디스크·클라우드 드라이브)에도 복사해 둔다. 암호화된 파일만 PC 밖으로 나간다.
# 백업마다 무결성 표(<파일>.hmac)를 함께 만든다. 복원할 때 이 표로 파일이 바뀌거나 잘리지 않았는지 먼저 확인하므로
# PC 밖으로 복사할 때 두 파일을 같이 옮긴다.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
BACKUP_PASSPHRASE="$(grep -E '^BACKUP_PASSPHRASE=' .env.server | cut -d= -f2-)"
[ -n "$BACKUP_PASSPHRASE" ] || { echo ".env.server 에 BACKUP_PASSPHRASE 를 넣어야 백업합니다." >&2; exit 1; }
export BACKUP_PASSPHRASE
mkdir -p backups
file="backups/unknot-$(date +%Y%m%d-%H%M%S).dump.enc"
tmp="$file.partial"
trap 'rm -f "$tmp" "$tmp.hmac"' EXIT
docker compose -f docker-compose.server.yml --env-file .env.server exec -T postgres \
  pg_dump -U unknot -d unknot --format=custom \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -out "$tmp"
# 무결성 표: 암호문 전체의 HMAC-SHA256. AES-CBC 는 내용이 바뀐 것을 스스로 알아채지 못한다.
# 키는 문구에서 따로 뽑는다(PBKDF2, 백업마다 새 소금). 표만으로는 문구를 암호문보다 쉽게 맞혀 볼 수 없다.
salt="$(openssl rand -hex 8)"
key="$(openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -S "$salt" -pass env:BACKUP_PASSPHRASE -P | sed -n 's/^key=//p')"
[ -n "$key" ] || { echo "무결성 표의 키를 만들지 못했습니다." >&2; exit 1; }
mac="$(openssl dgst -sha256 -mac HMAC -macopt "hexkey:$key" -r "$tmp" | cut -d' ' -f1)"
[ "${#mac}" -eq 64 ] || { echo "무결성 표를 만들지 못했습니다." >&2; exit 1; }
printf 'unknot-backup-mac v1 pbkdf2-sha256 200000 %s %s\n' "$salt" "$mac" > "$tmp.hmac"
mv "$tmp.hmac" "$file.hmac"
mv "$tmp" "$file"
echo "백업: $file ($(du -h "$file" | cut -f1)) + 무결성 표 $file.hmac"
# 14일보다 오래된 백업은 지운다
find backups -name 'unknot-*.dump*' -mtime +14 -delete
