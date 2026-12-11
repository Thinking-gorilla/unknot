-- M7: 휴일 목록은 통째로 바꾼다(캘린더 수정)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON calendar_holidays TO unknot_app;
  END IF;
END $$;
