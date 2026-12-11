-- M9: 문제·지식 문서의 연결은 해제할 수 있다
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON problem_tickets, problem_tasks, knowledge_links TO unknot_app;
  END IF;
END $$;
