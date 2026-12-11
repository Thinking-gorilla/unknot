-- M2: 참여자·프로젝트 구성원·기본 배정 규칙은 빼면 행을 지운다(이력은 ticket_events·audit_logs에 남는다)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON ticket_participants, project_members, assignment_rules TO unknot_app;
  END IF;
END $$;
