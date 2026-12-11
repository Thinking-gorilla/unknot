-- M8: GitHub 계정 대응은 통째로 바꾼다
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON github_accounts TO unknot_app;
  END IF;
END $$;
