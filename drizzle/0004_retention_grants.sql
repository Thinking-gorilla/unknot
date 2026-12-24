-- 보존 기간이 지난 행을 워커의 정리 작업이 지운다(물리 설계 5.2). 앱 계정에 그 테이블의 DELETE 권한을 준다.
-- 재전송 판정 키, 워커 생존 신호, 메일 발송 기록, 읽은 알림, CI 검사 기록, 로컬 에이전트 실행기와 실행 기록.
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON request_keys, worker_heartbeats, mail_deliveries, notifications, check_runs, local_agents, agent_jobs TO unknot_app;
  END IF;
END $$;
