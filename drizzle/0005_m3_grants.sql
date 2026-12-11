-- M3: 쓴 설치 state 와 수명이 끝난 웹훅 기록은 지운다(정리 작업)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON github_setup_states, webhook_deliveries, transfer_previews TO unknot_app;
  END IF;
END $$;
