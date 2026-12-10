-- unknot 물리 스키마 (PostgreSQL 17) — M1 범위: 계정·권한, 접수, 연동 토큰, 감사·발송
-- 논리 설계: 02_테이블정의서.md · 코드값: 03_코드·상태정의서.md · 설명: 05_물리설계.md
-- 빈 데이터베이스에 처음부터 끝까지 한 번에 실행한다.
-- 실제 적용은 src/server/db/schema.ts 에서 만든 마이그레이션(drizzle/)으로 한다. 이 파일은 그 기준이다.

-- ─────────────────────────────────────────────────────────────
-- A. 계정·권한
-- ─────────────────────────────────────────────────────────────

CREATE TABLE organizations (
  id                         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id                  uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  name                       text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  agent_two_factor_required  boolean NOT NULL DEFAULT false,
  created_at                 timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE customers (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id        uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  organization_id  bigint NOT NULL REFERENCES organizations (id),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  is_active        boolean NOT NULL DEFAULT true,
  ai_triage_enabled boolean NOT NULL DEFAULT false,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, name)
);

CREATE TABLE users (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id          uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  organization_id    bigint NOT NULL REFERENCES organizations (id),
  email              text CHECK (char_length(email) BETWEEN 3 AND 254),
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  password_hash      text,
  is_service_account boolean NOT NULL DEFAULT false,
  role               text NOT NULL CHECK (role IN ('admin', 'agent', 'member', 'customer_admin', 'customer')),
  customer_id        bigint,
  all_customers      boolean NOT NULL DEFAULT false,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  -- 2단계 초기화 시각. 이 뒤에 비밀번호를 바꿔야 2단계를 다시 등록할 수 있다
  two_factor_reset_at timestamptz,
  last_login_at      timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, customer_id) REFERENCES customers (organization_id, id),
  -- 고객 역할만 고객사를 가진다
  CONSTRAINT users_customer_role_ck CHECK ((role IN ('customer_admin', 'customer')) = (customer_id IS NOT NULL)),
  -- 전체 고객사 범위는 담당자에게만 준다(관리자는 항상 전체)
  CONSTRAINT users_all_customers_ck CHECK (NOT all_customers OR role = 'agent'),
  -- 서비스 계정은 이메일·비밀번호가 없어 로그인할 수 없고, 사람 계정은 둘 다 있다
  CONSTRAINT users_service_ck CHECK (
    (is_service_account AND email IS NULL AND password_hash IS NULL) OR
    (NOT is_service_account AND email IS NOT NULL AND password_hash IS NOT NULL)),
  -- 서비스 계정은 관리자가 될 수 없다
  CONSTRAINT users_service_role_ck CHECK (NOT is_service_account OR role <> 'admin')
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));
CREATE INDEX users_customer_idx ON users (customer_id) WHERE customer_id IS NOT NULL;

CREATE TABLE teams (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id        uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  organization_id  bigint NOT NULL REFERENCES organizations (id),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, name)
);

CREATE TABLE team_members (
  organization_id  bigint NOT NULL,
  team_id          bigint NOT NULL,
  user_id          bigint NOT NULL,
  added_at         timestamptz NOT NULL DEFAULT now(),
  added_by         bigint REFERENCES users (id),
  PRIMARY KEY (team_id, user_id),
  FOREIGN KEY (organization_id, team_id) REFERENCES teams (organization_id, id),
  FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id)
);
CREATE INDEX team_members_user_idx ON team_members (user_id);

CREATE TABLE agent_customer_access (
  organization_id  bigint NOT NULL,
  user_id          bigint NOT NULL,
  customer_id      bigint NOT NULL,
  granted_at       timestamptz NOT NULL DEFAULT now(),
  granted_by       bigint REFERENCES users (id),
  PRIMARY KEY (user_id, customer_id),
  FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id),
  FOREIGN KEY (organization_id, customer_id) REFERENCES customers (organization_id, id)
);
CREATE INDEX agent_customer_access_customer_idx ON agent_customer_access (customer_id);

CREATE TABLE user_sessions (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_hash    text NOT NULL UNIQUE,
  user_id       bigint NOT NULL REFERENCES users (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  revoke_reason text CHECK (revoke_reason IN ('logout', 'password_changed', 'password_reset', 'deactivated',
                                              'role_changed', 'two_factor_reset', 'admin')),
  CHECK (expires_at > created_at),
  CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);
CREATE INDEX user_sessions_user_idx ON user_sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE login_challenges (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_hash    text NOT NULL UNIQUE,
  user_id       bigint NOT NULL REFERENCES users (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  failed_count  integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  consumed_at   timestamptz
);

CREATE TABLE login_throttles (
  scope            text NOT NULL CHECK (scope IN ('account', 'source', 'account_source')),
  key_hash         text NOT NULL,
  failed_count     integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  last_failed_at   timestamptz NOT NULL DEFAULT now(),
  next_allowed_at  timestamptz,
  locked_until     timestamptz,
  PRIMARY KEY (scope, key_hash)
);

CREATE TABLE user_two_factors (
  user_id           bigint PRIMARY KEY REFERENCES users (id),
  secret_encrypted  text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  confirmed_at      timestamptz,
  last_used_step    bigint
);

CREATE TABLE two_factor_recovery_codes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    bigint NOT NULL REFERENCES user_two_factors (user_id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  used_at    timestamptz,
  UNIQUE (user_id, code_hash)
);

CREATE TABLE invitations (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id         uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  organization_id   bigint NOT NULL REFERENCES organizations (id),
  email             text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
  role              text NOT NULL CHECK (role IN ('admin', 'agent', 'member', 'customer_admin', 'customer')),
  customer_id       bigint,
  team_id           bigint,
  token_nonce       text NOT NULL,
  token_hash        text NOT NULL UNIQUE,
  expires_at        timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  invited_by        bigint NOT NULL REFERENCES users (id),
  accepted_at       timestamptz,
  accepted_user_id  bigint REFERENCES users (id),
  revoked_at        timestamptz,
  FOREIGN KEY (organization_id, customer_id) REFERENCES customers (organization_id, id),
  FOREIGN KEY (organization_id, team_id) REFERENCES teams (organization_id, id),
  CONSTRAINT invitations_customer_role_ck CHECK ((role IN ('customer_admin', 'customer')) = (customer_id IS NOT NULL)),
  CONSTRAINT invitations_team_ck CHECK (team_id IS NULL OR role IN ('admin', 'agent')),
  CONSTRAINT invitations_accept_ck CHECK ((accepted_at IS NULL) = (accepted_user_id IS NULL)),
  CONSTRAINT invitations_end_ck CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);
-- 한 이메일에 살아 있는 초대는 하나
CREATE UNIQUE INDEX invitations_open_email_key ON invitations (lower(email))
  WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE TABLE password_resets (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      bigint NOT NULL REFERENCES users (id),
  token_nonce  text NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  used_at      timestamptz,
  revoked_at   timestamptz
);
CREATE UNIQUE INDEX password_resets_open_user_key ON password_resets (user_id)
  WHERE used_at IS NULL AND revoked_at IS NULL;

-- ─────────────────────────────────────────────────────────────
-- B. 접수
-- ─────────────────────────────────────────────────────────────

CREATE TABLE service_subtypes (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id  bigint NOT NULL REFERENCES organizations (id),
  code             text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,29}$'),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  is_active        boolean NOT NULL DEFAULT true,
  sort_order       integer NOT NULL DEFAULT 0,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, code)
);

CREATE TABLE request_forms (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id        uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  organization_id  bigint NOT NULL REFERENCES organizations (id),
  slug             text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,49}$'),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  customer_id      bigint,
  fixed_type       text CHECK (fixed_type IN ('incident', 'bug', 'service_request', 'improvement')),
  is_active        boolean NOT NULL DEFAULT true,
  version          integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       bigint REFERENCES users (id),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, customer_id) REFERENCES customers (organization_id, id)
);

-- 위젯이 발급되는 프로젝트의 영구 식별자를 M1에서 만든다. M2에서 같은 행을 확장한다.
CREATE TABLE projects (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id        uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  organization_id  bigint NOT NULL REFERENCES organizations (id),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  is_active        boolean NOT NULL DEFAULT true,
  UNIQUE (organization_id, id)
);

-- 키에 연결된 고객 범위를 다른 고객사의 양식으로 옮길 수 없다.
ALTER TABLE request_forms ADD UNIQUE (organization_id, customer_id, id);
CREATE TABLE widgets (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_key       text NOT NULL DEFAULT ('pk_' || gen_random_uuid()::text) UNIQUE,
  organization_id  bigint NOT NULL REFERENCES organizations (id),
  project_id       bigint NOT NULL UNIQUE,
  customer_id      bigint NOT NULL,
  form_id          bigint NOT NULL,
  allowed_origins  text[] NOT NULL DEFAULT '{}',
  is_active        boolean NOT NULL DEFAULT false,
  version          integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id),
  FOREIGN KEY (organization_id, customer_id, form_id) REFERENCES request_forms (organization_id, customer_id, id),
  CHECK (NOT is_active OR cardinality(allowed_origins) > 0),
  CHECK (array_position(allowed_origins, NULL) IS NULL)
);

CREATE TABLE ticket_counters (
  organization_id  bigint PRIMARY KEY REFERENCES organizations (id),
  last_number      integer NOT NULL DEFAULT 0 CHECK (last_number >= 0)
);

CREATE TABLE tickets (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id          uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  organization_id    bigint NOT NULL REFERENCES organizations (id),
  number             integer NOT NULL CHECK (number >= 1),
  customer_id        bigint,
  project_id         bigint,
  channel            text NOT NULL CHECK (channel IN ('portal', 'public_form', 'widget', 'email', 'api')),
  form_id            bigint,
  type               text NOT NULL CHECK (type IN ('incident', 'bug', 'service_request', 'improvement')),
  intake_type        text NOT NULL CHECK (intake_type IN ('incident', 'bug', 'service_request', 'improvement')),
  subtype_id         bigint,
  title              text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  body               text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 20000),
  environment        text CHECK (char_length(environment) <= 2000),
  repro_steps        text CHECK (char_length(repro_steps) <= 5000),
  expected_result    text CHECK (char_length(expected_result) <= 2000),
  done_criteria      text CHECK (char_length(done_criteria) <= 2000),
  status             text NOT NULL DEFAULT 'new'
                       CHECK (status IN ('new', 'in_progress', 'waiting_for_requester', 'resolved', 'closed')),
  version            integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  requester_user_id  bigint,
  requester_contact  text NOT NULL CHECK (requester_contact IN ('account', 'email', 'none')),
  reply_email        text CHECK (char_length(reply_email) BETWEEN 3 AND 254),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, number),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, customer_id) REFERENCES customers (organization_id, id),
  FOREIGN KEY (organization_id, project_id) REFERENCES projects (organization_id, id),
  FOREIGN KEY (organization_id, form_id) REFERENCES request_forms (organization_id, id),
  FOREIGN KEY (organization_id, subtype_id) REFERENCES service_subtypes (organization_id, id),
  FOREIGN KEY (organization_id, requester_user_id) REFERENCES users (organization_id, id),
  -- 세부 유형은 서비스 요청에만 있고, 서비스 요청은 반드시 가진다
  CONSTRAINT tickets_subtype_ck CHECK ((type = 'service_request') = (subtype_id IS NOT NULL)),
  -- 요청자 연락 방식과 값의 일치
  CONSTRAINT tickets_contact_ck CHECK (
    (requester_contact = 'account' AND requester_user_id IS NOT NULL AND reply_email IS NULL) OR
    (requester_contact = 'email'   AND requester_user_id IS NULL     AND reply_email IS NOT NULL) OR
    (requester_contact = 'none'    AND requester_user_id IS NULL     AND reply_email IS NULL)),
  -- 채널별로 허용하는 연락 방식
  CONSTRAINT tickets_channel_ck CHECK (
    (channel = 'portal'      AND requester_contact = 'account') OR
    (channel = 'api'         AND requester_contact = 'account') OR
    (channel = 'public_form' AND requester_contact = 'email' AND form_id IS NOT NULL) OR
    (channel = 'widget'      AND customer_id IS NOT NULL AND form_id IS NOT NULL AND requester_contact IN ('email', 'none')) OR
    (channel = 'email'       AND requester_contact IN ('account', 'email')))
);
CREATE INDEX tickets_requester_idx ON tickets (requester_user_id, updated_at DESC, id DESC)
  WHERE requester_user_id IS NOT NULL;
CREATE INDEX tickets_customer_idx ON tickets (customer_id, updated_at DESC, id DESC)
  WHERE customer_id IS NOT NULL;
CREATE INDEX tickets_org_updated_idx ON tickets (organization_id, updated_at DESC, id DESC);

CREATE INDEX tickets_project_idx ON tickets (project_id, updated_at DESC, id DESC) WHERE project_id IS NOT NULL;

CREATE TABLE ticket_participants (
  ticket_id  bigint NOT NULL REFERENCES tickets (id),
  user_id    bigint NOT NULL REFERENCES users (id),
  role       text NOT NULL CHECK (role IN ('requester', 'participant')),
  added_at   timestamptz NOT NULL DEFAULT now(),
  added_by   bigint REFERENCES users (id),
  PRIMARY KEY (ticket_id, user_id)
);
CREATE INDEX ticket_participants_user_idx ON ticket_participants (user_id);
-- 티켓의 요청자는 하나
CREATE UNIQUE INDEX ticket_participants_requester_key ON ticket_participants (ticket_id) WHERE role = 'requester';

CREATE TABLE ticket_events (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ticket_id      bigint NOT NULL REFERENCES tickets (id),
  kind           text NOT NULL CHECK (kind IN ('created')),
  is_public      boolean NOT NULL,
  actor_user_id  bigint REFERENCES users (id),
  detail         jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ticket_events_ticket_idx ON ticket_events (ticket_id, occurred_at, id);

CREATE TABLE submissions (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id  bigint NOT NULL REFERENCES organizations (id),
  form_id          bigint,
  user_id          bigint,
  widget_id        bigint,
  idempotency_key  text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 100),
  request_hash     text NOT NULL,
  ticket_id        bigint NOT NULL UNIQUE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, ticket_id) REFERENCES tickets (organization_id, id),
  FOREIGN KEY (organization_id, widget_id) REFERENCES widgets (organization_id, id),
  FOREIGN KEY (organization_id, form_id) REFERENCES request_forms (organization_id, id),
  FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id),
  CONSTRAINT submissions_scope_ck CHECK (num_nonnulls(form_id, user_id, widget_id) = 1)
);
CREATE UNIQUE INDEX submissions_form_key ON submissions (form_id, idempotency_key) WHERE form_id IS NOT NULL;
CREATE UNIQUE INDEX submissions_user_key ON submissions (user_id, idempotency_key) WHERE user_id IS NOT NULL;

CREATE UNIQUE INDEX submissions_widget_key ON submissions (widget_id, idempotency_key) WHERE widget_id IS NOT NULL;

CREATE TABLE uploads (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id         uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  organization_id   bigint NOT NULL REFERENCES organizations (id),
  form_id           bigint REFERENCES request_forms (id),
  uploader_user_id  bigint REFERENCES users (id),
  claim_hash        text,
  file_name         text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 255),
  content_type      text NOT NULL CHECK (char_length(content_type) BETWEEN 1 AND 100),
  size_bytes        bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  storage_key       text NOT NULL UNIQUE,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'attached', 'expired')),
  expires_at        timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  -- 공개 양식 업로드는 양식과 소유 확인값을, 로그인 업로드는 올린 사용자를 가진다
  CONSTRAINT uploads_scope_ck CHECK (
    (form_id IS NOT NULL AND uploader_user_id IS NULL AND claim_hash IS NOT NULL) OR
    (form_id IS NULL AND uploader_user_id IS NOT NULL AND claim_hash IS NULL))
);
CREATE INDEX uploads_expiry_idx ON uploads (expires_at) WHERE status = 'pending';

CREATE TABLE attachments (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id     uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  ticket_id     bigint NOT NULL REFERENCES tickets (id),
  upload_id     bigint NOT NULL UNIQUE REFERENCES uploads (id),
  file_name     text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 255),
  content_type  text NOT NULL,
  size_bytes    bigint NOT NULL CHECK (size_bytes >= 1),
  storage_key   text NOT NULL UNIQUE,
  -- 확정할 때 저장소가 알려 준 내용 식별값. 확정 뒤 내용이 바뀌지 않았는지 확인한다
  storage_etag  text NOT NULL CHECK (char_length(storage_etag) BETWEEN 1 AND 200),
  visibility    text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'internal')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  created_by    bigint REFERENCES users (id)
);
CREATE INDEX attachments_ticket_idx ON attachments (ticket_id);

CREATE TABLE rate_limit_buckets (
  scope         text NOT NULL CHECK (scope IN ('public_form_source', 'public_form', 'widget_source', 'widget_project', 'auth_source', 'password_reset_account', 'api_token',
                                     'public_upload_source', 'public_upload_form', 'public_read_source')),
  key_hash      text NOT NULL,
  window_start  timestamptz NOT NULL,
  count         integer NOT NULL DEFAULT 0 CHECK (count >= 0),
  PRIMARY KEY (scope, key_hash, window_start)
);
CREATE INDEX rate_limit_buckets_window_idx ON rate_limit_buckets (window_start);

-- ─────────────────────────────────────────────────────────────
-- I. 연동 (외부 API·MCP)
-- ─────────────────────────────────────────────────────────────

CREATE TABLE api_tokens (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id        uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  organization_id  bigint NOT NULL,
  user_id          bigint NOT NULL,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  token_prefix     text NOT NULL CHECK (char_length(token_prefix) = 12),
  token_hash       text NOT NULL UNIQUE,
  scopes           text[] NOT NULL CHECK (
                     cardinality(scopes) >= 1 AND
                     scopes <@ ARRAY['tickets:read', 'tickets:write', 'notes:write', 'projects:read', 'projects:write']),
  allow_mcp        boolean NOT NULL DEFAULT true,
  expires_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       bigint NOT NULL REFERENCES users (id),
  last_used_at     timestamptz,
  last_used_via    text CHECK (last_used_via IN ('api', 'mcp')),
  revoked_at       timestamptz,
  revoked_by       bigint REFERENCES users (id),
  revoke_reason    text CHECK (revoke_reason IN ('manual', 'role_changed', 'deactivated')),
  FOREIGN KEY (organization_id, user_id) REFERENCES users (organization_id, id),
  CHECK (expires_at > created_at),
  CHECK ((revoked_at IS NULL) = (revoke_reason IS NULL))
);
CREATE INDEX api_tokens_user_idx ON api_tokens (user_id) WHERE revoked_at IS NULL;

-- ─────────────────────────────────────────────────────────────
-- H. 감사·발송
-- ─────────────────────────────────────────────────────────────

CREATE TABLE mail_deliveries (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id        uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  organization_id  bigint NOT NULL REFERENCES organizations (id),
  kind             text NOT NULL CHECK (kind IN ('invitation', 'password_reset')),
  to_email         text NOT NULL CHECK (char_length(to_email) BETWEEN 3 AND 254),
  invitation_id    bigint REFERENCES invitations (id),
  password_reset_id bigint REFERENCES password_resets (id),
  status           text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed')),
  attempts         integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error       text CHECK (char_length(last_error) <= 500),
  created_at       timestamptz NOT NULL DEFAULT now(),
  sent_at          timestamptz,
  CONSTRAINT mail_deliveries_target_ck CHECK (
    (kind = 'invitation' AND invitation_id IS NOT NULL AND password_reset_id IS NULL) OR
    (kind = 'password_reset' AND password_reset_id IS NOT NULL AND invitation_id IS NULL)),
  CONSTRAINT mail_deliveries_sent_ck CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);
CREATE INDEX mail_deliveries_status_idx ON mail_deliveries (status, created_at) WHERE status <> 'sent';

CREATE TABLE audit_logs (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id  bigint REFERENCES organizations (id),
  occurred_at      timestamptz NOT NULL DEFAULT now(),
  actor_user_id    bigint REFERENCES users (id),
  via              text NOT NULL DEFAULT 'web' CHECK (via IN ('web', 'api', 'mcp', 'system')),
  api_token_id     bigint REFERENCES api_tokens (id),
  action           text NOT NULL CHECK (char_length(action) BETWEEN 3 AND 60),
  target_type      text NOT NULL CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget')),
  target_id        text,
  before           jsonb,
  after            jsonb,
  reason           text CHECK (char_length(reason) BETWEEN 1 AND 500),
  request_id       text,
  -- 토큰으로 한 동작은 토큰을, 화면·시스템 동작은 토큰 없이 남긴다
  CONSTRAINT audit_logs_via_ck CHECK ((via IN ('api', 'mcp')) = (api_token_id IS NOT NULL))
);
CREATE INDEX audit_logs_org_time_idx ON audit_logs (organization_id, occurred_at DESC, id DESC);
CREATE INDEX audit_logs_target_idx ON audit_logs (target_type, target_id, occurred_at DESC);

-- 변경 이력과 티켓 이력은 고치거나 지울 수 없다
CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% 는 추가만 할 수 있습니다', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER ticket_events_append_only BEFORE UPDATE OR DELETE ON ticket_events
  FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ─────────────────────────────────────────────────────────────
-- 운영 기반 (M0에서 만든 테이블)
-- ─────────────────────────────────────────────────────────────

CREATE TABLE worker_heartbeats (
  worker_id     text PRIMARY KEY,
  build_id      text NOT NULL,
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);

-- 서비스 토큰을 부를 수 있는 주소. 비어 있으면 제한하지 않는다.
ALTER TABLE api_tokens ADD COLUMN allowed_cidrs cidr[];

-- 실패한 시도와 탐지용 기록. 변경 이력과 달리 90일 뒤 지운다.
CREATE TABLE security_events (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id  bigint REFERENCES organizations (id),
  occurred_at      timestamptz NOT NULL DEFAULT now(),
  kind             text NOT NULL CHECK (kind IN ('login_failed', 'second_factor_failed', 'reauth_failed',
                                                 'token_rejected', 'token_scope_denied', 'token_action_denied',
                                                 'token_source_denied', 'out_of_scope_access')),
  user_id          bigint REFERENCES users (id),
  api_token_id     bigint REFERENCES api_tokens (id),
  account_key_hash text,
  source_key_hash  text,
  detail           jsonb
);
CREATE INDEX security_events_time_idx ON security_events (occurred_at DESC);
CREATE INDEX security_events_token_idx ON security_events (api_token_id, occurred_at DESC) WHERE api_token_id IS NOT NULL;
