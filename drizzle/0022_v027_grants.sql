-- v0.27: 보존 기간이 지난 채널 발송 기록은 정리 작업이 지운다
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON channel_deliveries TO unknot_app;
  END IF;
END $$;
