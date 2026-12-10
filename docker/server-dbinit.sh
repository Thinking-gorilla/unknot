#!/usr/bin/env bash
# DB 계정과 권한을 맞춘다. pnpm server:up 때마다, 그리고 복원 뒤에 실행된다. 여러 번 실행해도 결과가 같다.
#   unknot          슈퍼유저. 이 스크립트, 백업·복원, 사람의 점검에만 쓴다. 앱은 쓰지 않는다.
#   unknot_migrate  테이블 소유자. 마이그레이션(DDL)과 시드만 실행한다.
#   unknot_app      웹·워커. public 의 테이블은 읽기·추가·수정만 하고 DDL·TRUNCATE 는 못 한다.
#                   DELETE 는 마이그레이션이 테이블별로 따로 준다. 작업 큐 스키마(pgboss)는 앱 소유다.
set -euo pipefail
: "${APP_DB_PASSWORD:?APP_DB_PASSWORD 가 필요합니다}"
: "${MIGRATE_DB_PASSWORD:?MIGRATE_DB_PASSWORD 가 필요합니다}"

psql -v ON_ERROR_STOP=1 -q -v app_pw="$APP_DB_PASSWORD" -v migrate_pw="$MIGRATE_DB_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN', r)
  FROM unnest(ARRAY['unknot_migrate', 'unknot_app']) AS r
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) \gexec
ALTER ROLE unknot_migrate PASSWORD :'migrate_pw';
ALTER ROLE unknot_app PASSWORD :'app_pw';

REVOKE ALL ON DATABASE unknot FROM PUBLIC;
GRANT CONNECT ON DATABASE unknot TO unknot_migrate, unknot_app;
GRANT CREATE ON DATABASE unknot TO unknot_migrate;
GRANT USAGE, CREATE ON SCHEMA public TO unknot_migrate;
GRANT USAGE ON SCHEMA public TO unknot_app;
CREATE SCHEMA IF NOT EXISTS pgboss;

-- 이미 있는 객체의 소유자를 맞춘다(슈퍼유저로 만들어진 옛 DB, 옛 덤프를 복원한 DB).
DO $$
DECLARE
  target record;
  obj record;
BEGIN
  FOR target IN
    SELECT * FROM (VALUES ('public', 'unknot_migrate'), ('drizzle', 'unknot_migrate'), ('pgboss', 'unknot_app')) AS t(nsp, owner)
     WHERE EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = t.nsp)
  LOOP
    IF target.nsp <> 'public' THEN
      EXECUTE format('ALTER SCHEMA %I OWNER TO %I', target.nsp, target.owner);
    END IF;
    FOR obj IN
      SELECT c.oid::regclass AS name, c.relkind
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = target.nsp AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
         AND pg_get_userbyid(c.relowner) <> target.owner
         -- 컬럼에 딸린 순번은 테이블을 따라간다
         AND NOT (c.relkind = 'S' AND EXISTS (
               SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype IN ('a', 'i')))
         -- 분할 테이블의 자식은 부모보다 먼저 바꿔도 된다
    LOOP
      EXECUTE format('ALTER %s %s OWNER TO %I',
        CASE obj.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'TABLE' END,
        obj.name, target.owner);
    END LOOP;
    FOR obj IN
      SELECT p.oid::regprocedure AS name
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = target.nsp AND pg_get_userbyid(p.proowner) <> target.owner
    LOOP
      EXECUTE format('ALTER ROUTINE %s OWNER TO %I', obj.name, target.owner);
    END LOOP;
    FOR obj IN
      SELECT t.oid::regtype AS name
        FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
       WHERE n.nspname = target.nsp AND t.typtype IN ('e', 'd') AND pg_get_userbyid(t.typowner) <> target.owner
    LOOP
      EXECUTE format('ALTER TYPE %s OWNER TO %I', obj.name, target.owner);
    END LOOP;
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO unknot_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO unknot_app;
ALTER DEFAULT PRIVILEGES FOR ROLE unknot_migrate IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO unknot_app;
ALTER DEFAULT PRIVILEGES FOR ROLE unknot_migrate IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO unknot_app;
SQL
echo "DB 계정과 권한을 맞췄습니다."
