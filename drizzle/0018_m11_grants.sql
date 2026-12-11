-- M11: 관계는 지우고, 정책은 통째로 바꾼다
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON ticket_relations, resolution_policies, ola_policies, approval_policies TO unknot_app;
  END IF;
END $$;
