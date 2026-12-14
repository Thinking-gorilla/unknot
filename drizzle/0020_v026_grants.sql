-- v0.26: 주기 근거 지정 해제와 저장소 담당자 빼기는 행을 지운다
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON cycle_releases, project_repository_owners TO unknot_app;
  END IF;
END $$;
