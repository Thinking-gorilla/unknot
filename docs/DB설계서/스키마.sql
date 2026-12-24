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
  -- 서비스 계정은 전달되지 않는 내부 주소(svc-<uuid>@service.invalid)를 가진다
  email              text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
  email_verified     boolean NOT NULL DEFAULT true,
  image              text,
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  is_service_account boolean NOT NULL DEFAULT false,
  role               text NOT NULL CHECK (role IN ('admin', 'agent', 'member', 'customer_admin', 'customer')),
  customer_id        bigint,
  all_customers      boolean NOT NULL DEFAULT false,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  -- 화면 보기 모드. 메뉴와 첫 화면만 바꾸고 권한에는 쓰지 않는다
  view_mode          text NOT NULL DEFAULT 'workspace' CONSTRAINT users_view_mode_ck CHECK (view_mode IN ('workspace', 'personal')),
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  last_login_at      timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, customer_id) REFERENCES customers (organization_id, id),
  -- 고객 역할만 고객사를 가진다
  CONSTRAINT users_customer_role_ck CHECK ((role IN ('customer_admin', 'customer')) = (customer_id IS NOT NULL)),
  -- 전체 고객사 범위는 담당자에게만 준다(관리자는 항상 전체)
  CONSTRAINT users_all_customers_ck CHECK (NOT all_customers OR role = 'agent'),
  -- 서비스 계정만 내부 주소를 쓴다. 비밀번호 계정 행(user_accounts)이 없어 로그인할 수 없다
  CONSTRAINT users_service_ck CHECK (is_service_account = (email LIKE 'svc-%@service.invalid')),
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

-- 아래 네 테이블은 인증 라이브러리(Better Auth)가 읽고 쓴다. 컬럼 구성은 라이브러리를 따른다.
CREATE TABLE user_accounts (
  id                        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id                   bigint NOT NULL UNIQUE REFERENCES users (id),
  provider_id               text NOT NULL CHECK (provider_id = 'credential'),
  account_id                text NOT NULL,
  -- Argon2id 해시
  password                  text NOT NULL,
  access_token              text,
  refresh_token             text,
  id_token                  text,
  access_token_expires_at   timestamptz,
  refresh_token_expires_at  timestamptz,
  scope                     text,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, account_id)
);

CREATE TABLE user_sessions (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- 쿠키에는 이 값에 서버 비밀키 서명을 붙여 담는다. 이 값만으로는 세션을 얻을 수 없다
  token         text NOT NULL UNIQUE,
  user_id       bigint NOT NULL REFERENCES users (id),
  expires_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  ip_address    text,
  user_agent    text,
  -- 아래 둘은 우리 코드가 쓴다: 유휴 한도 계산, 다시 인증한 시각
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  reauth_at     timestamptz
);
CREATE INDEX user_sessions_user_idx ON user_sessions (user_id);

CREATE TABLE auth_verifications (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  identifier  text NOT NULL,
  value       text NOT NULL,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_verifications_identifier_idx ON auth_verifications (identifier);

CREATE TABLE login_throttles (
  scope            text NOT NULL CHECK (scope IN ('account', 'source', 'account_source')),
  key_hash         text NOT NULL,
  failed_count     integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  last_failed_at   timestamptz NOT NULL DEFAULT now(),
  next_allowed_at  timestamptz,
  locked_until     timestamptz,
  PRIMARY KEY (scope, key_hash)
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
  -- 위젯에 연결된 고객 범위를 다른 고객사의 양식으로 옮길 수 없다
  UNIQUE (organization_id, customer_id, id),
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
  revoke_reason    text CHECK (revoke_reason IN ('manual', 'role_changed', 'deactivated', 'admin_recovered')),
  -- 서비스 토큰을 부를 수 있는 주소. 비어 있으면 제한하지 않는다
  allowed_cidrs    cidr[],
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
  kind             text NOT NULL CHECK (kind IN ('invitation', 'password_reset', 'admin_notice')),
  to_email         text NOT NULL CHECK (char_length(to_email) BETWEEN 3 AND 254),
  invitation_id    bigint REFERENCES invitations (id),
  password_reset_id bigint REFERENCES password_resets (id),
  -- 알림 메일(admin_notice)의 내용. 비밀값을 넣지 않는다
  detail           jsonb,
  status           text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed')),
  attempts         integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error       text CHECK (char_length(last_error) <= 500),
  created_at       timestamptz NOT NULL DEFAULT now(),
  sent_at          timestamptz,
  CONSTRAINT mail_deliveries_target_ck CHECK (
    (kind = 'invitation' AND invitation_id IS NOT NULL AND password_reset_id IS NULL) OR
    (kind = 'password_reset' AND password_reset_id IS NOT NULL AND invitation_id IS NULL) OR
    (kind = 'admin_notice' AND password_reset_id IS NULL AND invitation_id IS NULL AND detail IS NOT NULL)),
  CONSTRAINT mail_deliveries_sent_ck CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);
CREATE INDEX mail_deliveries_status_idx ON mail_deliveries (status, created_at) WHERE status <> 'sent';

CREATE TABLE audit_logs (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id        uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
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

-- 실패한 시도와 탐지용 기록. 변경 이력과 달리 90일 뒤 지운다.
CREATE TABLE security_events (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id  bigint REFERENCES organizations (id),
  occurred_at      timestamptz NOT NULL DEFAULT now(),
  kind             text NOT NULL CHECK (kind IN ('login_failed', 'reauth_failed',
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

-- ════════════════════════════════════════════════════════════
-- M2 티켓 운영·프로젝트 (2026-12-10). 테이블 정의서 9장, API 명세 13장
-- ════════════════════════════════════════════════════════════

CREATE TABLE "assignment_rules" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "assignment_rules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"project_id" bigint,
	"ticket_type" text,
	"team_id" bigint NOT NULL,
	"assignee_user_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assignment_rules_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "assignment_rules_match_key" UNIQUE NULLS NOT DISTINCT("organization_id","project_id","ticket_type"),
	CONSTRAINT "assignment_rules_type_ck" CHECK (ticket_type IN ('incident', 'bug', 'service_request', 'improvement'))
);

CREATE TABLE "cycles" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "cycles_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"project_id" bigint NOT NULL,
	"number" integer NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"scope_confirmed_at" timestamp with time zone,
	"scope_confirmed_by" bigint,
	"scope_reason" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	"completed_by" bigint,
	CONSTRAINT "cycles_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "cycles_project_number_key" UNIQUE("project_id","number"),
	CONSTRAINT "cycles_project_id_key" UNIQUE("project_id","id"),
	CONSTRAINT "cycles_number_ck" CHECK (number >= 1),
	CONSTRAINT "cycles_status_ck" CHECK (status IN ('open', 'completed')),
	CONSTRAINT "cycles_completed_ck" CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
	CONSTRAINT "cycles_scope_ck" CHECK ((scope_confirmed_at IS NULL) = (scope_reason IS NULL)),
	CONSTRAINT "cycles_reason_ck" CHECK (char_length(scope_reason) BETWEEN 1 AND 500)
);

CREATE TABLE "message_mentions" (
	"message_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	CONSTRAINT "message_mentions_message_id_user_id_pk" PRIMARY KEY("message_id","user_id")
);

CREATE TABLE "notification_settings" (
	"user_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"email" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_settings_user_id_kind_pk" PRIMARY KEY("user_id","kind"),
	CONSTRAINT "notification_settings_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response'))
);

CREATE TABLE "notifications" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "notifications_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"ticket_id" bigint,
	"task_id" bigint,
	"detail" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "notifications_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "notifications_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response'))
);

CREATE TABLE "project_members" (
	"project_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"role" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by" bigint,
	CONSTRAINT "project_members_project_id_user_id_pk" PRIMARY KEY("project_id","user_id"),
	CONSTRAINT "project_members_role_ck" CHECK (role IN ('owner', 'member'))
);

CREATE TABLE "reply_drafts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "reply_drafts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"body" text NOT NULL,
	"created_by" bigint NOT NULL,
	"api_token_id" bigint,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" bigint,
	"decided_at" timestamp with time zone,
	"message_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reply_drafts_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "reply_drafts_body_ck" CHECK (char_length(body) BETWEEN 1 AND 20000),
	CONSTRAINT "reply_drafts_status_ck" CHECK (status IN ('pending', 'approved', 'discarded')),
	CONSTRAINT "reply_drafts_decided_ck" CHECK ((status = 'pending') = (decided_at IS NULL) AND (status = 'pending') = (decided_by IS NULL)),
	CONSTRAINT "reply_drafts_message_ck" CHECK ((status = 'approved') = (message_id IS NOT NULL))
);

CREATE TABLE "request_keys" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "request_keys_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"user_id" bigint NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"message_id" bigint,
	"draft_id" bigint,
	"task_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "request_keys_user_key" UNIQUE("user_id","idempotency_key"),
	CONSTRAINT "request_keys_key_ck" CHECK (char_length(idempotency_key) BETWEEN 8 AND 100),
	CONSTRAINT "request_keys_result_ck" CHECK (num_nonnulls(message_id, draft_id, task_id) = 1)
);

CREATE TABLE "stage_confirmations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stage_confirmations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"cycle_id" bigint NOT NULL,
	"stage" text NOT NULL,
	"reason" text NOT NULL,
	"confirmed_by" bigint NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stage_confirmations_cycle_stage_key" UNIQUE("cycle_id","stage"),
	CONSTRAINT "stage_confirmations_stage_ck" CHECK (stage IN ('qa', 'release', 'notice')),
	CONSTRAINT "stage_confirmations_reason_ck" CHECK (char_length(reason) BETWEEN 1 AND 500)
);

CREATE TABLE "tasks" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "tasks_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"project_id" bigint NOT NULL,
	"cycle_id" bigint,
	"title" text NOT NULL,
	"description" text,
	"assignee_user_id" bigint,
	"start_date" date,
	"due_date" date,
	"status" text DEFAULT 'todo' NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tasks_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "tasks_project_id_key" UNIQUE("project_id","id"),
	CONSTRAINT "tasks_title_ck" CHECK (char_length(title) BETWEEN 1 AND 200),
	CONSTRAINT "tasks_description_ck" CHECK (char_length(description) <= 5000),
	CONSTRAINT "tasks_status_ck" CHECK (status IN ('todo', 'in_progress', 'done')),
	CONSTRAINT "tasks_progress_ck" CHECK (progress BETWEEN 0 AND 100 AND (status <> 'done' OR progress = 100)),
	CONSTRAINT "tasks_dates_ck" CHECK (due_date >= start_date),
	CONSTRAINT "tasks_version_ck" CHECK (version >= 1)
);

CREATE TABLE "ticket_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"author_user_id" bigint,
	"visibility" text NOT NULL,
	"purpose" text NOT NULL,
	"body" text NOT NULL,
	"via" text DEFAULT 'web' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_messages_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "ticket_messages_visibility_ck" CHECK (visibility IN ('public', 'internal')),
	CONSTRAINT "ticket_messages_purpose_ck" CHECK (purpose IN ('reply', 'note', 'waiting', 'resolution', 'reopen', 'reopen_request', 'system')),
	CONSTRAINT "ticket_messages_note_ck" CHECK ((purpose = 'note') = (visibility = 'internal')),
	CONSTRAINT "ticket_messages_body_ck" CHECK (char_length(body) BETWEEN 1 AND 20000),
	CONSTRAINT "ticket_messages_via_ck" CHECK (via IN ('web', 'api', 'mcp', 'system'))
);

CREATE TABLE "time_entries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "time_entries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"work_date" date NOT NULL,
	"minutes" integer NOT NULL,
	"note" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" bigint,
	CONSTRAINT "time_entries_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "time_entries_minutes_ck" CHECK (minutes BETWEEN 1 AND 1440),
	CONSTRAINT "time_entries_note_ck" CHECK (char_length(note) BETWEEN 1 AND 500),
	CONSTRAINT "time_entries_void_ck" CHECK ((voided_at IS NULL) = (voided_by IS NULL))
);

ALTER TABLE "audit_logs" DROP CONSTRAINT audit_logs_target_type_check;
ALTER TABLE "mail_deliveries" DROP CONSTRAINT mail_deliveries_kind_check;
ALTER TABLE "mail_deliveries" DROP CONSTRAINT "mail_deliveries_target_ck";
ALTER TABLE "ticket_events" DROP CONSTRAINT ticket_events_kind_check;
ALTER TABLE "attachments" ADD COLUMN "message_id" bigint;
ALTER TABLE "customers" ADD COLUMN "waiting_close_days" integer;
ALTER TABLE "mail_deliveries" ADD COLUMN "ticket_id" bigint;
ALTER TABLE "organizations" ADD COLUMN "timezone" text DEFAULT 'Asia/Seoul' NOT NULL;
ALTER TABLE "organizations" ADD COLUMN "waiting_reminder_days" integer DEFAULT 7 NOT NULL;
ALTER TABLE "organizations" ADD COLUMN "waiting_close_days" integer DEFAULT 14 NOT NULL;
ALTER TABLE "organizations" ADD COLUMN "reopen_request_days" integer DEFAULT 14 NOT NULL;
ALTER TABLE "projects" ADD COLUMN "description" text;
ALTER TABLE "projects" ADD COLUMN "goal" text;
ALTER TABLE "projects" ADD COLUMN "target_date" date;
ALTER TABLE "projects" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;
ALTER TABLE "projects" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;
ALTER TABLE "projects" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
ALTER TABLE "tickets" ADD COLUMN "urgency" text DEFAULT 'medium' NOT NULL;
ALTER TABLE "tickets" ADD COLUMN "impact" text DEFAULT 'medium' NOT NULL;
ALTER TABLE "tickets" ADD COLUMN "priority" text DEFAULT 'p3' NOT NULL;
ALTER TABLE "tickets" ADD COLUMN "team_id" bigint;
ALTER TABLE "tickets" ADD COLUMN "assignee_user_id" bigint;
ALTER TABLE "tickets" ADD COLUMN "cycle_id" bigint;
ALTER TABLE "tickets" ADD COLUMN "task_id" bigint;
ALTER TABLE "tickets" ADD COLUMN "first_assigned_at" timestamp with time zone;
ALTER TABLE "tickets" ADD COLUMN "started_at" timestamp with time zone;
ALTER TABLE "tickets" ADD COLUMN "first_response_at" timestamp with time zone;
ALTER TABLE "tickets" ADD COLUMN "resolved_at" timestamp with time zone;
ALTER TABLE "tickets" ADD COLUMN "closed_at" timestamp with time zone;
ALTER TABLE "tickets" ADD COLUMN "close_reason" text;
ALTER TABLE "tickets" ADD COLUMN "waiting_since" timestamp with time zone;
ALTER TABLE "tickets" ADD COLUMN "waiting_seconds" integer DEFAULT 0 NOT NULL;
ALTER TABLE "tickets" ADD COLUMN "reminder_sent_at" timestamp with time zone;
ALTER TABLE "tickets" ADD COLUMN "time_spent_minutes" integer DEFAULT 0 NOT NULL;
ALTER TABLE "tickets" ADD COLUMN "reopen_count" integer DEFAULT 0 NOT NULL;
ALTER TABLE "tickets" ADD COLUMN "reopen_requested_at" timestamp with time zone;
ALTER TABLE "assignment_rules" ADD CONSTRAINT "assignment_rules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "assignment_rules" ADD CONSTRAINT "assignment_rules_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "assignment_rules" ADD CONSTRAINT "assignment_rules_organization_id_team_id_teams_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."teams"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "assignment_rules" ADD CONSTRAINT "assignment_rules_organization_id_assignee_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","assignee_user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_scope_confirmed_by_users_id_fk" FOREIGN KEY ("scope_confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_completed_by_users_id_fk" FOREIGN KEY ("completed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "message_mentions" ADD CONSTRAINT "message_mentions_message_id_ticket_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."ticket_messages"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "message_mentions" ADD CONSTRAINT "message_mentions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "project_members" ADD CONSTRAINT "project_members_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "reply_drafts" ADD CONSTRAINT "reply_drafts_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "reply_drafts" ADD CONSTRAINT "reply_drafts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "reply_drafts" ADD CONSTRAINT "reply_drafts_api_token_id_api_tokens_id_fk" FOREIGN KEY ("api_token_id") REFERENCES "public"."api_tokens"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "reply_drafts" ADD CONSTRAINT "reply_drafts_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "reply_drafts" ADD CONSTRAINT "reply_drafts_message_id_ticket_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."ticket_messages"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "request_keys" ADD CONSTRAINT "request_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "request_keys" ADD CONSTRAINT "request_keys_message_id_ticket_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."ticket_messages"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "request_keys" ADD CONSTRAINT "request_keys_draft_id_reply_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."reply_drafts"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "request_keys" ADD CONSTRAINT "request_keys_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "stage_confirmations" ADD CONSTRAINT "stage_confirmations_cycle_id_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."cycles"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "stage_confirmations" ADD CONSTRAINT "stage_confirmations_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assignee_user_id_users_id_fk" FOREIGN KEY ("assignee_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_cycle_id_cycles_project_id_id_fk" FOREIGN KEY ("project_id","cycle_id") REFERENCES "public"."cycles"("project_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_messages" ADD CONSTRAINT "ticket_messages_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_messages" ADD CONSTRAINT "ticket_messages_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "cycles_open_key" ON "cycles" USING btree ("project_id") WHERE status = 'open';
CREATE INDEX "message_mentions_user_idx" ON "message_mentions" USING btree ("user_id");
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("user_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);
CREATE INDEX "notifications_unread_idx" ON "notifications" USING btree ("user_id") WHERE read_at IS NULL;
CREATE INDEX "project_members_user_idx" ON "project_members" USING btree ("user_id");
CREATE INDEX "reply_drafts_pending_idx" ON "reply_drafts" USING btree ("ticket_id") WHERE status = 'pending';
CREATE INDEX "tasks_project_idx" ON "tasks" USING btree ("project_id","status");
CREATE INDEX "ticket_messages_ticket_idx" ON "ticket_messages" USING btree ("ticket_id","created_at","id");
CREATE INDEX "time_entries_ticket_idx" ON "time_entries" USING btree ("ticket_id","work_date");
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_message_id_ticket_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."ticket_messages"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "mail_deliveries" ADD CONSTRAINT "mail_deliveries_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_team_id_teams_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."teams"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_organization_id_assignee_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","assignee_user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_project_id_cycle_id_cycles_project_id_id_fk" FOREIGN KEY ("project_id","cycle_id") REFERENCES "public"."cycles"("project_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_project_id_task_id_tasks_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."tasks"("project_id","id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "attachments_message_idx" ON "attachments" USING btree ("message_id") WHERE message_id IS NOT NULL;
CREATE INDEX "tickets_assignee_idx" ON "tickets" USING btree ("assignee_user_id") WHERE assignee_user_id IS NOT NULL AND status NOT IN ('resolved', 'closed');
CREATE INDEX "tickets_open_idx" ON "tickets" USING btree ("organization_id","created_at") WHERE status NOT IN ('resolved', 'closed');
CREATE INDEX "tickets_waiting_idx" ON "tickets" USING btree ("waiting_since") WHERE status = 'waiting_for_requester';
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft'));
ALTER TABLE "customers" ADD CONSTRAINT "customers_close_ck" CHECK (waiting_close_days BETWEEN 2 AND 90);
ALTER TABLE "mail_deliveries" ADD CONSTRAINT "mail_deliveries_kind_ck" CHECK (kind IN ('invitation', 'password_reset', 'admin_notice', 'ticket_notice'));
ALTER TABLE "mail_deliveries" ADD CONSTRAINT "mail_deliveries_target_ck" CHECK ((kind = 'invitation' AND invitation_id IS NOT NULL AND password_reset_id IS NULL AND ticket_id IS NULL) OR
    (kind = 'password_reset' AND password_reset_id IS NOT NULL AND invitation_id IS NULL AND ticket_id IS NULL) OR
    (kind = 'admin_notice' AND password_reset_id IS NULL AND invitation_id IS NULL AND ticket_id IS NULL AND detail IS NOT NULL) OR
    (kind = 'ticket_notice' AND password_reset_id IS NULL AND invitation_id IS NULL AND ticket_id IS NOT NULL AND detail IS NOT NULL));
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_timezone_ck" CHECK (char_length(timezone) BETWEEN 1 AND 50);
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_reminder_ck" CHECK (waiting_reminder_days BETWEEN 1 AND 60);
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_close_ck" CHECK (waiting_close_days BETWEEN 2 AND 90 AND waiting_close_days > waiting_reminder_days);
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_reopen_ck" CHECK (reopen_request_days BETWEEN 1 AND 90);
ALTER TABLE "projects" ADD CONSTRAINT "projects_description_ck" CHECK (char_length(description) <= 2000);
ALTER TABLE "projects" ADD CONSTRAINT "projects_goal_ck" CHECK (char_length(goal) <= 500);
ALTER TABLE "projects" ADD CONSTRAINT "projects_version_ck" CHECK (version >= 1);
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent'));
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_urgency_ck" CHECK (urgency IN ('low', 'medium', 'high', 'critical'));
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_impact_ck" CHECK (impact IN ('low', 'medium', 'high'));
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_priority_ck" CHECK (priority IN ('p1', 'p2', 'p3', 'p4'));
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_close_reason_ck" CHECK (close_reason IN ('confirmed', 'staff_closed', 'no_response'));
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_closed_ck" CHECK ((status = 'closed') = (closed_at IS NOT NULL AND close_reason IS NOT NULL));
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_resolved_ck" CHECK (status NOT IN ('resolved', 'closed') OR resolved_at IS NOT NULL OR close_reason = 'no_response');
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_waiting_ck" CHECK ((status = 'waiting_for_requester') = (waiting_since IS NOT NULL));
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_counts_ck" CHECK (waiting_seconds >= 0 AND time_spent_minutes >= 0 AND reopen_count >= 0);
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_cycle_ck" CHECK (cycle_id IS NULL OR project_id IS NOT NULL);
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_task_ck" CHECK (task_id IS NULL OR project_id IS NOT NULL);
-- M2: 참여자·프로젝트 구성원·기본 배정 규칙은 빼면 행을 지운다(이력은 ticket_events·audit_logs에 남는다)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON ticket_participants, project_members, assignment_rules TO unknot_app;
  END IF;
END $$;

-- ════════════════════════════════════════════════════════════
-- M3 GitHub 이관과 진행 확인 (2026-12-10). 테이블 정의서 10장, API 명세 14장
-- ════════════════════════════════════════════════════════════

CREATE TABLE "github_installations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "github_installations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"installation_id" bigint NOT NULL,
	"account_login" text NOT NULL,
	"account_type" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"settings_version" integer DEFAULT 1 NOT NULL,
	"connected_by" bigint NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "github_installations_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "github_installations_installation_id_unique" UNIQUE("installation_id"),
	CONSTRAINT "github_installations_login_ck" CHECK (char_length(account_login) BETWEEN 1 AND 100),
	CONSTRAINT "github_installations_type_ck" CHECK (account_type IN ('Organization', 'User')),
	CONSTRAINT "github_installations_status_ck" CHECK (status IN ('active', 'suspended', 'removed'))
);

CREATE TABLE "github_repositories" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "github_repositories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"installation_ref" bigint NOT NULL,
	"repo_id" bigint NOT NULL,
	"full_name" text NOT NULL,
	"is_private" boolean NOT NULL,
	"accessible" boolean DEFAULT true NOT NULL,
	"allowed" boolean DEFAULT false NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "github_repositories_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "github_repositories_installation_repo_key" UNIQUE("installation_ref","repo_id"),
	CONSTRAINT "github_repositories_name_ck" CHECK (char_length(full_name) BETWEEN 3 AND 200)
);

CREATE TABLE "github_setup_states" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "github_setup_states_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"state_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "github_setup_states_state_hash_unique" UNIQUE("state_hash"),
	CONSTRAINT "github_setup_states_hash_ck" CHECK (char_length(state_hash) = 64)
);

CREATE TABLE "github_transfers" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "github_transfers_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"ticket_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"marker" text NOT NULL,
	"request_key" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"error_kind" text,
	"error_message" text,
	"reconciled_at" timestamp with time zone,
	"reconcile_candidates" integer,
	"issue_number" integer,
	"issue_url" text,
	"issue_state" text,
	"issue_state_reason" text,
	"issue_synced_at" timestamp with time zone,
	"link_kind" text,
	"linked_at" timestamp with time zone,
	"unlinked_at" timestamp with time zone,
	"decided_by" bigint,
	"decision_reason" text,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "github_transfers_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "github_transfers_marker_unique" UNIQUE("marker"),
	CONSTRAINT "github_transfers_status_ck" CHECK (status IN ('queued', 'in_progress', 'linked', 'not_created', 'needs_review', 'unlinked')),
	CONSTRAINT "github_transfers_error_ck" CHECK (error_kind IN ('config', 'permission', 'temporary', 'rejected', 'unknown')),
	CONSTRAINT "github_transfers_link_ck" CHECK (link_kind IN ('created', 'reconciled', 'manual')),
	CONSTRAINT "github_transfers_linked_ck" CHECK (status NOT IN ('linked', 'unlinked') OR (issue_number IS NOT NULL AND issue_url IS NOT NULL AND linked_at IS NOT NULL)),
	CONSTRAINT "github_transfers_title_ck" CHECK (char_length(title) BETWEEN 1 AND 256),
	CONSTRAINT "github_transfers_body_ck" CHECK (char_length(body) BETWEEN 1 AND 65536),
	CONSTRAINT "github_transfers_message_ck" CHECK (char_length(error_message) <= 500 AND char_length(decision_reason) <= 500)
);

CREATE TABLE "pull_request_links" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "pull_request_links_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"transfer_id" bigint NOT NULL,
	"pr_number" integer NOT NULL,
	"title" text NOT NULL,
	"url" text NOT NULL,
	"state" text NOT NULL,
	"draft" boolean DEFAULT false NOT NULL,
	"merged_at" timestamp with time zone,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pull_request_links_transfer_pr_key" UNIQUE("transfer_id","pr_number"),
	CONSTRAINT "pull_request_links_state_ck" CHECK (state IN ('open', 'closed', 'merged')),
	CONSTRAINT "pull_request_links_merged_ck" CHECK ((state = 'merged') = (merged_at IS NOT NULL))
);

CREATE TABLE "transfer_previews" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "transfer_previews_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"ticket_version" integer NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "transfer_previews_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "transfer_previews_title_ck" CHECK (char_length(title) BETWEEN 1 AND 256),
	CONSTRAINT "transfer_previews_body_ck" CHECK (char_length(body) BETWEEN 1 AND 65536)
);

CREATE TABLE "webhook_deliveries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "webhook_deliveries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"delivery_id" text NOT NULL,
	"event" text NOT NULL,
	"action" text,
	"installation_id" bigint,
	"repo_id" bigint,
	"subject" jsonb NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "webhook_deliveries_delivery_id_unique" UNIQUE("delivery_id"),
	CONSTRAINT "webhook_deliveries_status_ck" CHECK (status IN ('received', 'processed', 'ignored', 'failed')),
	CONSTRAINT "webhook_deliveries_id_ck" CHECK (char_length(delivery_id) BETWEEN 1 AND 100)
);

ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_kind_ck";
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";
ALTER TABLE "ticket_events" DROP CONSTRAINT "ticket_events_kind_ck";
ALTER TABLE "projects" ADD COLUMN "repository_id" bigint;
ALTER TABLE "github_installations" ADD CONSTRAINT "github_installations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "github_installations" ADD CONSTRAINT "github_installations_connected_by_users_id_fk" FOREIGN KEY ("connected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "github_repositories" ADD CONSTRAINT "github_repositories_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "github_repositories" ADD CONSTRAINT "github_repositories_installation_ref_github_installations_id_fk" FOREIGN KEY ("installation_ref") REFERENCES "public"."github_installations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "github_setup_states" ADD CONSTRAINT "github_setup_states_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "github_setup_states" ADD CONSTRAINT "github_setup_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "pull_request_links" ADD CONSTRAINT "pull_request_links_transfer_id_github_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."github_transfers"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "transfer_previews" ADD CONSTRAINT "transfer_previews_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "transfer_previews" ADD CONSTRAINT "transfer_previews_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "transfer_previews" ADD CONSTRAINT "transfer_previews_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "github_installations_active_key" ON "github_installations" USING btree ("organization_id") WHERE status <> 'removed';
CREATE UNIQUE INDEX "github_transfers_active_key" ON "github_transfers" USING btree ("ticket_id","repository_id") WHERE status IN ('queued', 'in_progress', 'linked', 'needs_review');
CREATE UNIQUE INDEX "github_transfers_issue_key" ON "github_transfers" USING btree ("repository_id","issue_number") WHERE status = 'linked';
CREATE INDEX "github_transfers_ticket_idx" ON "github_transfers" USING btree ("ticket_id");
CREATE INDEX "webhook_deliveries_received_idx" ON "webhook_deliveries" USING btree ("received_at");
ALTER TABLE "projects" ADD CONSTRAINT "projects_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer'));
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed'));
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed'));
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent',
                   'transfer_requested', 'transfer_linked', 'transfer_failed', 'transfer_unlinked', 'issue_state_changed', 'pull_request_changed'));
-- M3: 쓴 설치 state 와 수명이 끝난 웹훅 기록은 지운다(정리 작업)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON github_setup_states, webhook_deliveries, transfer_previews TO unknot_app;
  END IF;
END $$;

-- ════════════════════════════════════════════════════════════
-- M4 QA·운영 반영 확인과 고객 해결 (2026-12-10). 테이블 정의서 11장, API 명세 15장
-- ════════════════════════════════════════════════════════════

CREATE TABLE "change_set_refs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "change_set_refs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"reference" text NOT NULL,
	"reason" text NOT NULL,
	"added_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "change_set_refs_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "change_set_refs_kind_ck" CHECK (kind IN ('commit', 'release')),
	CONSTRAINT "change_set_refs_reference_ck" CHECK (char_length(reference) BETWEEN 1 AND 200 AND (kind <> 'commit' OR reference ~ '^[0-9a-f]{7,40}$')),
	CONSTRAINT "change_set_refs_reason_ck" CHECK (char_length(reason) BETWEEN 1 AND 500)
);

CREATE TABLE "deploy_verifications" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "deploy_verifications_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"qa_result_id" bigint NOT NULL,
	"source" text NOT NULL,
	"version_ref" text NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"result" text NOT NULL,
	"evidence" text NOT NULL,
	"reason" text NOT NULL,
	"recorded_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deploy_verifications_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "deploy_verifications_source_ck" CHECK (source IN ('manual', 'deployment')),
	CONSTRAINT "deploy_verifications_result_ck" CHECK (result IN ('success', 'failed')),
	CONSTRAINT "deploy_verifications_version_ck" CHECK (char_length(version_ref) BETWEEN 1 AND 100),
	CONSTRAINT "deploy_verifications_text_ck" CHECK (char_length(evidence) BETWEEN 1 AND 500 AND char_length(reason) BETWEEN 1 AND 500)
);

CREATE TABLE "qa_results" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "qa_results_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"change_set_version" integer NOT NULL,
	"change_set" jsonb NOT NULL,
	"result" text NOT NULL,
	"evidence_url" text,
	"note" text NOT NULL,
	"recorded_by" bigint NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qa_results_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "qa_results_result_ck" CHECK (result IN ('passed', 'failed')),
	CONSTRAINT "qa_results_note_ck" CHECK (char_length(note) BETWEEN 1 AND 2000),
	CONSTRAINT "qa_results_url_ck" CHECK (char_length(evidence_url) <= 500)
);

ALTER TABLE "ticket_events" DROP CONSTRAINT "ticket_events_kind_ck";
ALTER TABLE "tickets" DROP CONSTRAINT "tickets_counts_ck";
ALTER TABLE "pull_request_links" ADD COLUMN "merge_commit_sha" text;
ALTER TABLE "pull_request_links" ADD COLUMN "excluded_at" timestamp with time zone;
ALTER TABLE "pull_request_links" ADD COLUMN "excluded_by" bigint;
ALTER TABLE "pull_request_links" ADD COLUMN "exclude_reason" text;
ALTER TABLE "tickets" ADD COLUMN "change_set_version" integer DEFAULT 0 NOT NULL;
ALTER TABLE "tickets" ADD COLUMN "released_version" text;
ALTER TABLE "change_set_refs" ADD CONSTRAINT "change_set_refs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "change_set_refs" ADD CONSTRAINT "change_set_refs_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_qa_result_id_qa_results_id_fk" FOREIGN KEY ("qa_result_id") REFERENCES "public"."qa_results"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "qa_results" ADD CONSTRAINT "qa_results_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "qa_results" ADD CONSTRAINT "qa_results_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "change_set_refs_ticket_idx" ON "change_set_refs" USING btree ("ticket_id");
CREATE INDEX "deploy_verifications_ticket_idx" ON "deploy_verifications" USING btree ("ticket_id","created_at");
CREATE INDEX "qa_results_ticket_idx" ON "qa_results" USING btree ("ticket_id","recorded_at");
ALTER TABLE "pull_request_links" ADD CONSTRAINT "pull_request_links_excluded_by_users_id_fk" FOREIGN KEY ("excluded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "pull_request_links" ADD CONSTRAINT "pull_request_links_excluded_ck" CHECK ((excluded_at IS NULL) = (exclude_reason IS NULL) AND (excluded_at IS NULL) = (excluded_by IS NULL));
ALTER TABLE "pull_request_links" ADD CONSTRAINT "pull_request_links_reason_ck" CHECK (char_length(exclude_reason) BETWEEN 1 AND 500);
ALTER TABLE "pull_request_links" ADD CONSTRAINT "pull_request_links_sha_ck" CHECK (merge_commit_sha ~ '^[0-9a-f]{40}$');
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent',
                   'transfer_requested', 'transfer_linked', 'transfer_failed', 'transfer_unlinked', 'issue_state_changed', 'pull_request_changed',
                   'change_set_changed', 'qa_recorded', 'deploy_verified'));
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_released_version_ck" CHECK (char_length(released_version) BETWEEN 1 AND 100);
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_counts_ck" CHECK (waiting_seconds >= 0 AND time_spent_minutes >= 0 AND reopen_count >= 0 AND change_set_version >= 0);
-- ════════════════════════════════════════════════════════════
-- M5 AI 분류 추천 (2026-12-10). 테이블 정의서 12장, API 명세 16장
-- ════════════════════════════════════════════════════════════

CREATE TABLE "triage_decisions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "triage_decisions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"run_id" bigint,
	"action" text NOT NULL,
	"before_type" text NOT NULL,
	"after_type" text NOT NULL,
	"before_team_id" bigint,
	"after_team_id" bigint,
	"reason" text NOT NULL,
	"decided_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "triage_decisions_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "triage_decisions_action_ck" CHECK (action IN ('accept', 'modify')),
	CONSTRAINT "triage_decisions_accept_ck" CHECK (action <> 'accept' OR run_id IS NOT NULL),
	CONSTRAINT "triage_decisions_reason_ck" CHECK (char_length(reason) BETWEEN 1 AND 500)
);

CREATE TABLE "triage_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "triage_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"run_key" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"model" text,
	"recommended_type" text,
	"recommended_team_id" bigint,
	"confidence" numeric(3, 2),
	"rationale" text,
	"redactions" jsonb DEFAULT '{"email":0,"phone":0,"rrn":0,"card":0,"secret":0}'::jsonb NOT NULL,
	"error" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"requested_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "triage_runs_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "triage_runs_ticket_key" UNIQUE("ticket_id","run_key"),
	CONSTRAINT "triage_runs_status_ck" CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
	CONSTRAINT "triage_runs_type_ck" CHECK (recommended_type IN ('incident', 'bug', 'service_request', 'improvement')),
	CONSTRAINT "triage_runs_result_ck" CHECK (status <> 'succeeded' OR (recommended_type IS NOT NULL AND confidence IS NOT NULL)),
	CONSTRAINT "triage_runs_confidence_ck" CHECK (confidence BETWEEN 0 AND 1),
	CONSTRAINT "triage_runs_text_ck" CHECK (char_length(run_key) BETWEEN 1 AND 100 AND char_length(rationale) <= 500 AND char_length(error) <= 500 AND char_length(model) <= 60)
);

ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_run_id_triage_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."triage_runs"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_before_team_id_teams_id_fk" FOREIGN KEY ("before_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_after_team_id_teams_id_fk" FOREIGN KEY ("after_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "triage_decisions" ADD CONSTRAINT "triage_decisions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "triage_runs" ADD CONSTRAINT "triage_runs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "triage_runs" ADD CONSTRAINT "triage_runs_recommended_team_id_teams_id_fk" FOREIGN KEY ("recommended_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "triage_runs" ADD CONSTRAINT "triage_runs_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "triage_decisions_ticket_idx" ON "triage_decisions" USING btree ("ticket_id");
CREATE INDEX "triage_runs_created_idx" ON "triage_runs" USING btree ("created_at");
-- ════════════════════════════════════════════════════════════
-- M6 이메일 접수·회신 (2026-12-10). 테이블 정의서 13장, API 명세 17장
-- ════════════════════════════════════════════════════════════

CREATE TABLE "inbound_mails" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "inbound_mails_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"mailbox_id" bigint NOT NULL,
	"message_id" text NOT NULL,
	"from_email" text NOT NULL,
	"from_name" text,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"reply_token_hash" text,
	"in_reply_to" text,
	"auth_result" text NOT NULL,
	"auto_kind" text,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'received' NOT NULL,
	"hold_reason" text,
	"ticket_id" bigint,
	"ticket_message_id" bigint,
	"attempts" integer DEFAULT 0 NOT NULL,
	"reviewed_by" bigint,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "inbound_mails_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "inbound_mails_mailbox_message_key" UNIQUE("mailbox_id","message_id"),
	CONSTRAINT "inbound_mails_status_ck" CHECK (status IN ('received', 'ticket_created', 'reply_added', 'held', 'ignored')),
	CONSTRAINT "inbound_mails_hold_ck" CHECK ((status = 'held') = (hold_reason IS NOT NULL) AND (hold_reason IS NULL OR hold_reason IN ('auth_failed', 'no_reference', 'token_invalid', 'token_expired', 'ticket_closed', 'sender_mismatch', 'sender_not_allowed', 'rate_limited'))),
	CONSTRAINT "inbound_mails_auth_ck" CHECK (auth_result IN ('pass', 'fail', 'none')),
	CONSTRAINT "inbound_mails_auto_ck" CHECK (auto_kind IN ('auto_reply', 'bounce', 'bulk')),
	CONSTRAINT "inbound_mails_text_ck" CHECK (char_length(message_id) BETWEEN 1 AND 500 AND char_length(from_email) BETWEEN 3 AND 254 AND char_length(from_name) <= 200 AND char_length(subject) BETWEEN 1 AND 500 AND char_length(body) <= 20000 AND char_length(in_reply_to) <= 500 AND char_length(review_note) <= 500)
);

CREATE TABLE "mailboxes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "mailboxes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"address" text NOT NULL,
	"customer_id" bigint,
	"accept_guests" boolean DEFAULT false NOT NULL,
	"secret_version" integer DEFAULT 1 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mailboxes_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "mailboxes_address_key" UNIQUE("address"),
	CONSTRAINT "mailboxes_address_ck" CHECK (char_length(address) BETWEEN 3 AND 254 AND address = lower(address)),
	CONSTRAINT "mailboxes_secret_version_ck" CHECK (secret_version >= 1)
);

ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_kind_ck";
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";
ALTER TABLE "ticket_messages" DROP CONSTRAINT "ticket_messages_via_ck";
ALTER TABLE "tickets" ADD COLUMN "reply_token_hash" text;
ALTER TABLE "inbound_mails" ADD CONSTRAINT "inbound_mails_mailbox_id_mailboxes_id_fk" FOREIGN KEY ("mailbox_id") REFERENCES "public"."mailboxes"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "inbound_mails" ADD CONSTRAINT "inbound_mails_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "inbound_mails" ADD CONSTRAINT "inbound_mails_ticket_message_id_ticket_messages_id_fk" FOREIGN KEY ("ticket_message_id") REFERENCES "public"."ticket_messages"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "inbound_mails" ADD CONSTRAINT "inbound_mails_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "mailboxes" ADD CONSTRAINT "mailboxes_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "mailboxes" ADD CONSTRAINT "mailboxes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "mailboxes" ADD CONSTRAINT "mailboxes_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "inbound_mails_status_idx" ON "inbound_mails" USING btree ("status","received_at");
CREATE INDEX "inbound_mails_from_idx" ON "inbound_mails" USING btree ("mailbox_id","from_email","received_at");
CREATE INDEX "mailboxes_org_idx" ON "mailboxes" USING btree ("organization_id");
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_reply_token_key" UNIQUE("reply_token_hash");
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail'));
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received'));
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received'));
ALTER TABLE "ticket_messages" ADD CONSTRAINT "ticket_messages_via_ck" CHECK (via IN ('web', 'api', 'mcp', 'system', 'email'));
-- ════════════════════════════════════════════════════════════
-- M7 SLA·에스컬레이션 (2026-12-10). 테이블 정의서 14장, API 명세 18장
-- ════════════════════════════════════════════════════════════

CREATE TABLE "business_calendars" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "business_calendars_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"timezone" text DEFAULT 'Asia/Seoul' NOT NULL,
	"hours" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "business_calendars_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "business_calendars_org_name_key" UNIQUE("organization_id","name"),
	CONSTRAINT "business_calendars_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100 AND char_length(timezone) BETWEEN 1 AND 50),
	CONSTRAINT "business_calendars_hours_ck" CHECK (jsonb_typeof(hours) = 'array' AND jsonb_array_length(hours) = 7)
);

CREATE TABLE "calendar_holidays" (
	"calendar_id" bigint NOT NULL,
	"holiday_date" date NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "calendar_holidays_calendar_id_holiday_date_pk" PRIMARY KEY("calendar_id","holiday_date"),
	CONSTRAINT "calendar_holidays_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100)
);

CREATE TABLE "sla_policies" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "sla_policies_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"customer_id" bigint,
	"calendar_id" bigint NOT NULL,
	"targets" jsonb NOT NULL,
	"warn_percent" integer DEFAULT 80 NOT NULL,
	"pause_on_waiting" boolean DEFAULT true NOT NULL,
	"escalation_team_id" bigint,
	"escalation_user_id" bigint,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sla_policies_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "sla_policies_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100),
	CONSTRAINT "sla_policies_warn_ck" CHECK (warn_percent BETWEEN 50 AND 95)
);

CREATE TABLE "ticket_deadlines" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_deadlines_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ticket_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"policy_id" bigint NOT NULL,
	"policy_version" integer NOT NULL,
	"target_minutes" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"paused_minutes" integer DEFAULT 0 NOT NULL,
	"paused_at" timestamp with time zone,
	"warn_at" timestamp with time zone NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"met_at" timestamp with time zone,
	"warned_at" timestamp with time zone,
	"breached_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_deadlines_ticket_kind_key" UNIQUE("ticket_id","kind"),
	CONSTRAINT "ticket_deadlines_kind_ck" CHECK (kind IN ('response', 'resolution')),
	CONSTRAINT "ticket_deadlines_minutes_ck" CHECK (target_minutes > 0 AND paused_minutes >= 0),
	CONSTRAINT "ticket_deadlines_order_ck" CHECK (warn_at <= due_at)
);

ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_kind_ck";
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";
ALTER TABLE "ticket_events" DROP CONSTRAINT "ticket_events_kind_ck";
ALTER TABLE "business_calendars" ADD CONSTRAINT "business_calendars_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "calendar_holidays" ADD CONSTRAINT "calendar_holidays_calendar_id_business_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."business_calendars"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_calendar_id_business_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."business_calendars"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_escalation_team_id_teams_id_fk" FOREIGN KEY ("escalation_team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_escalation_user_id_users_id_fk" FOREIGN KEY ("escalation_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "sla_policies" ADD CONSTRAINT "sla_policies_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_deadlines" ADD CONSTRAINT "ticket_deadlines_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_deadlines" ADD CONSTRAINT "ticket_deadlines_policy_id_sla_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."sla_policies"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "sla_policies_scope_key" ON "sla_policies" USING btree ("organization_id",coalesce("customer_id", 0)) WHERE is_active;
CREATE INDEX "ticket_deadlines_open_idx" ON "ticket_deadlines" USING btree ("due_at") WHERE met_at IS NULL AND paused_at IS NULL;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy'));
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached'));
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached'));
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent',
                   'transfer_requested', 'transfer_linked', 'transfer_failed', 'transfer_unlinked', 'issue_state_changed', 'pull_request_changed',
                   'change_set_changed', 'qa_recorded', 'deploy_verified', 'sla_warning', 'sla_breached'));
-- ════════════════════════════════════════════════════════════
-- M8 GitHub Projects·CI·배포, 작업 이슈 (2026-12-10). 테이블 정의서 15장, API 명세 19장
-- ════════════════════════════════════════════════════════════

CREATE TABLE "check_runs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "check_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"repository_id" bigint NOT NULL,
	"check_run_id" bigint NOT NULL,
	"head_sha" text NOT NULL,
	"name" text NOT NULL,
	"status" text NOT NULL,
	"conclusion" text,
	"url" text,
	"pr_numbers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"event_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "check_runs_repo_run_key" UNIQUE("repository_id","check_run_id"),
	CONSTRAINT "check_runs_status_ck" CHECK (status IN ('queued', 'in_progress', 'completed')),
	CONSTRAINT "check_runs_text_ck" CHECK (char_length(head_sha) BETWEEN 1 AND 64 AND char_length(name) BETWEEN 1 AND 200 AND char_length(conclusion) <= 30 AND char_length(url) <= 500)
);

CREATE TABLE "deployment_records" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "deployment_records_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"repository_id" bigint NOT NULL,
	"external_id" text NOT NULL,
	"kind" text NOT NULL,
	"github_deployment_id" bigint,
	"release_version" text,
	"environment" text,
	"is_production" boolean DEFAULT false NOT NULL,
	"result" text NOT NULL,
	"commit_sha" text,
	"url" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"rolled_back_at" timestamp with time zone,
	"rolled_back_by_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deployment_records_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "deployment_records_repo_external_key" UNIQUE("repository_id","external_id"),
	CONSTRAINT "deployment_records_kind_ck" CHECK (kind IN ('release', 'deployment', 'rollback', 'approval')),
	CONSTRAINT "deployment_records_result_ck" CHECK ((kind = 'release' AND result = 'published') OR (kind IN ('deployment', 'rollback') AND result IN ('success', 'failure')) OR (kind = 'approval' AND result IN ('approved', 'rejected'))),
	CONSTRAINT "deployment_records_rollback_ck" CHECK ((rolled_back_at IS NULL) = (rolled_back_by_id IS NULL)),
	CONSTRAINT "deployment_records_text_ck" CHECK (char_length(external_id) BETWEEN 1 AND 100 AND char_length(release_version) <= 100 AND char_length(environment) <= 100 AND char_length(commit_sha) <= 64 AND char_length(url) <= 500)
);

CREATE TABLE "deployment_ticket_links" (
	"deployment_record_id" bigint NOT NULL,
	"ticket_id" bigint NOT NULL,
	CONSTRAINT "deployment_ticket_links_deployment_record_id_ticket_id_pk" PRIMARY KEY("deployment_record_id","ticket_id")
);

CREATE TABLE "github_accounts" (
	"organization_id" bigint NOT NULL,
	"login" text NOT NULL,
	"user_id" bigint NOT NULL,
	CONSTRAINT "github_accounts_organization_id_login_pk" PRIMARY KEY("organization_id","login"),
	CONSTRAINT "github_accounts_org_user_key" UNIQUE("organization_id","user_id"),
	CONSTRAINT "github_accounts_login_ck" CHECK (char_length(login) BETWEEN 1 AND 100 AND login = lower(login))
);

CREATE TABLE "project_items" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "project_items_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"transfer_id" bigint NOT NULL,
	"github_project_id" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"item_id" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"registered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_items_transfer_project_key" UNIQUE("transfer_id","github_project_id"),
	CONSTRAINT "project_items_status_ck" CHECK (status IN ('queued', 'registered', 'failed') AND (status <> 'registered' OR item_id IS NOT NULL)),
	CONSTRAINT "project_items_text_ck" CHECK (char_length(github_project_id) BETWEEN 1 AND 100 AND char_length(item_id) <= 100 AND char_length(error_message) <= 500)
);

CREATE TABLE "task_issue_links" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "task_issue_links_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"task_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"origin" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"marker" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"issue_number" integer,
	"issue_url" text,
	"issue_state" text,
	"assignee_login" text,
	"sync_paused_reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"error_kind" text,
	"error_message" text,
	"synced_at" timestamp with time zone,
	"decided_by" bigint,
	"decision_reason" text,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_issue_links_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "task_issue_links_marker_unique" UNIQUE("marker"),
	CONSTRAINT "task_issue_links_origin_ck" CHECK (origin IN ('created', 'imported')),
	CONSTRAINT "task_issue_links_status_ck" CHECK (status IN ('queued', 'in_progress', 'linked', 'needs_review', 'not_created', 'disconnected')),
	CONSTRAINT "task_issue_links_linked_ck" CHECK (status <> 'linked' OR issue_number IS NOT NULL),
	CONSTRAINT "task_issue_links_error_ck" CHECK (error_kind IN ('config', 'permission', 'temporary', 'rejected', 'unknown')),
	CONSTRAINT "task_issue_links_text_ck" CHECK (char_length(title) BETWEEN 1 AND 256 AND char_length(body) <= 20000 AND char_length(marker) <= 100 AND char_length(issue_url) <= 500
          AND char_length(assignee_login) <= 100 AND char_length(sync_paused_reason) <= 200 AND char_length(error_message) <= 500 AND char_length(decision_reason) <= 500)
);

ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";
ALTER TABLE "ticket_events" DROP CONSTRAINT "ticket_events_kind_ck";
ALTER TABLE "cycles" ADD COLUMN "release_record_id" bigint;
ALTER TABLE "cycles" ADD COLUMN "release_set_by" bigint;
ALTER TABLE "cycles" ADD COLUMN "release_set_at" timestamp with time zone;
ALTER TABLE "deploy_verifications" ADD COLUMN "deployment_record_id" bigint;
ALTER TABLE "projects" ADD COLUMN "github_project_id" text;
ALTER TABLE "projects" ADD COLUMN "issue_import_mode" text DEFAULT 'off' NOT NULL;
ALTER TABLE "projects" ADD COLUMN "issue_import_value" text;
ALTER TABLE "check_runs" ADD CONSTRAINT "check_runs_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "deployment_records" ADD CONSTRAINT "deployment_records_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "deployment_records" ADD CONSTRAINT "deployment_records_rolled_back_by_id_deployment_records_id_fk" FOREIGN KEY ("rolled_back_by_id") REFERENCES "public"."deployment_records"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "deployment_ticket_links" ADD CONSTRAINT "deployment_ticket_links_deployment_record_id_deployment_records_id_fk" FOREIGN KEY ("deployment_record_id") REFERENCES "public"."deployment_records"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "deployment_ticket_links" ADD CONSTRAINT "deployment_ticket_links_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "github_accounts" ADD CONSTRAINT "github_accounts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "github_accounts" ADD CONSTRAINT "github_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "project_items" ADD CONSTRAINT "project_items_transfer_id_github_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."github_transfers"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "task_issue_links" ADD CONSTRAINT "task_issue_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "deployment_records_repo_time_idx" ON "deployment_records" USING btree ("repository_id","occurred_at" DESC NULLS LAST,"id" DESC NULLS LAST);
CREATE INDEX "deployment_ticket_links_ticket_idx" ON "deployment_ticket_links" USING btree ("ticket_id");
CREATE UNIQUE INDEX "task_issue_links_active_key" ON "task_issue_links" USING btree ("task_id") WHERE status IN ('queued', 'in_progress', 'linked', 'needs_review');
CREATE UNIQUE INDEX "task_issue_links_issue_key" ON "task_issue_links" USING btree ("repository_id","issue_number") WHERE status = 'linked';
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_release_record_id_deployment_records_id_fk" FOREIGN KEY ("release_record_id") REFERENCES "public"."deployment_records"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_release_set_by_users_id_fk" FOREIGN KEY ("release_set_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_deployment_record_id_deployment_records_id_fk" FOREIGN KEY ("deployment_record_id") REFERENCES "public"."deployment_records"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy', 'github_account', 'task_issue_link'));
ALTER TABLE "cycles" ADD CONSTRAINT "cycles_release_ck" CHECK ((release_record_id IS NULL) = (release_set_by IS NULL) AND (release_record_id IS NULL) = (release_set_at IS NULL));
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_record_ck" CHECK ((source = 'deployment') = (deployment_record_id IS NOT NULL));
ALTER TABLE "projects" ADD CONSTRAINT "projects_github_project_ck" CHECK (char_length(github_project_id) BETWEEN 1 AND 100);
ALTER TABLE "projects" ADD CONSTRAINT "projects_import_ck" CHECK (issue_import_mode IN ('off', 'label', 'milestone') AND (issue_import_mode = 'off' OR char_length(issue_import_value) BETWEEN 1 AND 100));
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent',
                   'transfer_requested', 'transfer_linked', 'transfer_failed', 'transfer_unlinked', 'issue_state_changed', 'pull_request_changed',
                   'change_set_changed', 'qa_recorded', 'deploy_verified', 'sla_warning', 'sla_breached', 'deployment_rolled_back'));

-- ════════════════════════════════════════════════════════════
-- M9 운영 장애·문제·지식 문서 (2026-12-10). 테이블 정의서 16장, API 명세 20장
-- ════════════════════════════════════════════════════════════
CREATE TABLE "knowledge_articles" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "knowledge_articles_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"audience" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint NOT NULL,
	"updated_by" bigint NOT NULL,
	"submitted_at" timestamp with time zone,
	"published_by" bigint,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_articles_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "knowledge_articles_org_slug_key" UNIQUE("organization_id","slug"),
	CONSTRAINT "knowledge_articles_audience_ck" CHECK (audience IN ('public', 'internal')),
	CONSTRAINT "knowledge_articles_status_ck" CHECK (status IN ('draft', 'in_review', 'published')),
	CONSTRAINT "knowledge_articles_review_ck" CHECK (status <> 'in_review' OR submitted_at IS NOT NULL),
	CONSTRAINT "knowledge_articles_published_ck" CHECK (status <> 'published' OR (published_by IS NOT NULL AND published_at IS NOT NULL)),
	CONSTRAINT "knowledge_articles_text_ck" CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 3 AND 80 AND char_length(title) BETWEEN 1 AND 200 AND char_length(body) BETWEEN 1 AND 50000)
);

CREATE TABLE "knowledge_links" (
	"ticket_id" bigint NOT NULL,
	"article_id" bigint NOT NULL,
	"linked_by" bigint NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_links_ticket_id_article_id_pk" PRIMARY KEY("ticket_id","article_id")
);

CREATE TABLE "monitoring_alerts" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "monitoring_alerts_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"source_id" bigint NOT NULL,
	"alert_key" text NOT NULL,
	"service" text NOT NULL,
	"environment" text NOT NULL,
	"ticket_id" bigint NOT NULL,
	"event_count" integer DEFAULT 1 NOT NULL,
	"first_at" timestamp with time zone NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "monitoring_alerts_ticket_key" UNIQUE("ticket_id"),
	CONSTRAINT "monitoring_alerts_count_ck" CHECK (event_count >= 1 AND last_at >= first_at)
);

CREATE TABLE "monitoring_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "monitoring_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"source_id" bigint NOT NULL,
	"external_id" text NOT NULL,
	"status" text NOT NULL,
	"alert_key" text NOT NULL,
	"service" text NOT NULL,
	"environment" text NOT NULL,
	"severity" text,
	"title" text NOT NULL,
	"summary" text,
	"url" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"outcome" text NOT NULL,
	"alert_id" bigint,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monitoring_events_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "monitoring_events_source_external_key" UNIQUE("source_id","external_id"),
	CONSTRAINT "monitoring_events_status_ck" CHECK (status IN ('firing', 'resolved')),
	CONSTRAINT "monitoring_events_severity_ck" CHECK (severity IN ('critical', 'major', 'minor', 'info')),
	CONSTRAINT "monitoring_events_outcome_ck" CHECK (outcome IN ('ticket_created', 'grouped', 'resolved', 'ignored')),
	CONSTRAINT "monitoring_events_alert_ck" CHECK ((outcome = 'ignored') OR (alert_id IS NOT NULL)),
	CONSTRAINT "monitoring_events_text_ck" CHECK (char_length(external_id) BETWEEN 1 AND 200 AND char_length(alert_key) BETWEEN 1 AND 200 AND char_length(service) BETWEEN 1 AND 100
          AND char_length(environment) BETWEEN 1 AND 50 AND char_length(title) BETWEEN 1 AND 200 AND char_length(summary) <= 5000 AND char_length(url) <= 2000)
);

CREATE TABLE "monitoring_sources" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "monitoring_sources_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"customer_id" bigint,
	"project_id" bigint,
	"services" jsonb NOT NULL,
	"secret_version" integer DEFAULT 1 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_received_at" timestamp with time zone,
	"last_result" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "monitoring_sources_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "monitoring_sources_org_name_key" UNIQUE("organization_id","name"),
	CONSTRAINT "monitoring_sources_name_ck" CHECK (char_length(name) BETWEEN 1 AND 100),
	CONSTRAINT "monitoring_sources_services_ck" CHECK (jsonb_typeof(services) = 'array' AND jsonb_array_length(services) BETWEEN 1 AND 20),
	CONSTRAINT "monitoring_sources_secret_version_ck" CHECK (secret_version >= 1),
	CONSTRAINT "monitoring_sources_result_ck" CHECK (last_result IN ('accepted', 'duplicate', 'rejected', 'auth_failed'))
);

CREATE TABLE "problem_tasks" (
	"problem_id" bigint NOT NULL,
	"task_id" bigint NOT NULL,
	"linked_by" bigint NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "problem_tasks_problem_id_task_id_pk" PRIMARY KEY("problem_id","task_id")
);

CREATE TABLE "problem_tickets" (
	"problem_id" bigint NOT NULL,
	"ticket_id" bigint NOT NULL,
	"linked_by" bigint NOT NULL,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "problem_tickets_problem_id_ticket_id_pk" PRIMARY KEY("problem_id","ticket_id")
);

CREATE TABLE "problems" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "problems_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"service" text NOT NULL,
	"symptom" text NOT NULL,
	"cause" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"owner_user_id" bigint,
	"resolved_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "problems_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "problems_org_number_key" UNIQUE("organization_id","number"),
	CONSTRAINT "problems_status_ck" CHECK (status IN ('pending', 'investigating', 'known_error', 'resolved')),
	CONSTRAINT "problems_cause_ck" CHECK (status NOT IN ('known_error', 'resolved') OR cause IS NOT NULL),
	CONSTRAINT "problems_resolved_ck" CHECK ((status = 'resolved') = (resolved_at IS NOT NULL)),
	CONSTRAINT "problems_text_ck" CHECK (char_length(title) BETWEEN 1 AND 200 AND char_length(service) BETWEEN 1 AND 100 AND char_length(symptom) BETWEEN 1 AND 10000 AND char_length(cause) BETWEEN 1 AND 10000)
);

ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";
ALTER TABLE "ticket_events" DROP CONSTRAINT "ticket_events_kind_ck";
ALTER TABLE "tickets" DROP CONSTRAINT "tickets_channel_check"; -- 스키마.sql 첫 정의는 이름 없는 열 제약이다
ALTER TABLE "tickets" DROP CONSTRAINT "tickets_channel_ck";
ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "knowledge_articles" ADD CONSTRAINT "knowledge_articles_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "knowledge_links" ADD CONSTRAINT "knowledge_links_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "knowledge_links" ADD CONSTRAINT "knowledge_links_article_id_knowledge_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."knowledge_articles"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "knowledge_links" ADD CONSTRAINT "knowledge_links_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "monitoring_alerts" ADD CONSTRAINT "monitoring_alerts_source_id_monitoring_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."monitoring_sources"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "monitoring_alerts" ADD CONSTRAINT "monitoring_alerts_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "monitoring_events" ADD CONSTRAINT "monitoring_events_source_id_monitoring_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."monitoring_sources"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "monitoring_events" ADD CONSTRAINT "monitoring_events_alert_id_monitoring_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."monitoring_alerts"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "monitoring_sources" ADD CONSTRAINT "monitoring_sources_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "monitoring_sources" ADD CONSTRAINT "monitoring_sources_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "monitoring_sources" ADD CONSTRAINT "monitoring_sources_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "monitoring_sources" ADD CONSTRAINT "monitoring_sources_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "problem_tasks" ADD CONSTRAINT "problem_tasks_problem_id_problems_id_fk" FOREIGN KEY ("problem_id") REFERENCES "public"."problems"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "problem_tasks" ADD CONSTRAINT "problem_tasks_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "problem_tasks" ADD CONSTRAINT "problem_tasks_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "problem_tickets" ADD CONSTRAINT "problem_tickets_problem_id_problems_id_fk" FOREIGN KEY ("problem_id") REFERENCES "public"."problems"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "problem_tickets" ADD CONSTRAINT "problem_tickets_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "problem_tickets" ADD CONSTRAINT "problem_tickets_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "problems" ADD CONSTRAINT "problems_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "problems" ADD CONSTRAINT "problems_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "problems" ADD CONSTRAINT "problems_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "knowledge_articles_org_updated_idx" ON "knowledge_articles" USING btree ("organization_id","updated_at");
CREATE INDEX "knowledge_links_article_idx" ON "knowledge_links" USING btree ("article_id");
CREATE INDEX "monitoring_alerts_key_idx" ON "monitoring_alerts" USING btree ("source_id","alert_key","service","environment");
CREATE INDEX "monitoring_events_source_idx" ON "monitoring_events" USING btree ("source_id","received_at");
CREATE INDEX "problem_tasks_task_idx" ON "problem_tasks" USING btree ("task_id");
CREATE INDEX "problem_tickets_ticket_idx" ON "problem_tickets" USING btree ("ticket_id");
CREATE INDEX "problems_org_updated_idx" ON "problems" USING btree ("organization_id","updated_at");
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy', 'github_account', 'task_issue_link',
                                                        'monitoring_source', 'problem', 'knowledge_article'));
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent',
                   'transfer_requested', 'transfer_linked', 'transfer_failed', 'transfer_unlinked', 'issue_state_changed', 'pull_request_changed',
                   'change_set_changed', 'qa_recorded', 'deploy_verified', 'sla_warning', 'sla_breached', 'deployment_rolled_back',
                   'monitoring_alert', 'monitoring_resolved', 'problem_linked', 'problem_unlinked'));
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_channel_values_ck" CHECK (channel IN ('portal', 'public_form', 'widget', 'email', 'api', 'monitoring'));
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_channel_ck" CHECK ((channel = 'portal'      AND requester_contact = 'account') OR
    (channel = 'api'         AND requester_contact = 'account') OR
    (channel = 'public_form' AND requester_contact = 'email' AND form_id IS NOT NULL) OR
    (channel = 'widget'      AND customer_id IS NOT NULL AND form_id IS NOT NULL AND requester_contact IN ('email', 'none')) OR
    (channel = 'email'       AND requester_contact IN ('account', 'email')) OR
    (channel = 'monitoring'  AND requester_contact = 'none'));

-- ════════════════════════════════════════════════════════════
-- M10 고객 포털·양식 설정, 저장 보기 (2026-12-11). 테이블 정의서 17장, API 명세 21장
-- ════════════════════════════════════════════════════════════
CREATE TABLE "request_type_settings" (
	"organization_id" bigint NOT NULL,
	"ticket_type" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"visibility" text DEFAULT 'public' NOT NULL,
	"required_fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "request_type_settings_organization_id_ticket_type_pk" PRIMARY KEY("organization_id","ticket_type"),
	CONSTRAINT "request_type_settings_type_ck" CHECK (ticket_type IN ('incident', 'bug', 'service_request', 'improvement')),
	CONSTRAINT "request_type_settings_visibility_ck" CHECK (visibility IN ('public', 'portal', 'staff')),
	CONSTRAINT "request_type_settings_required_ck" CHECK (jsonb_typeof(required_fields) = 'array')
);

CREATE TABLE "ticket_views" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_views_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"owner_user_id" bigint NOT NULL,
	"team_id" bigint,
	"name" text NOT NULL,
	"filters" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_views_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "ticket_views_name_ck" CHECK (char_length(name) BETWEEN 1 AND 60),
	CONSTRAINT "ticket_views_filters_ck" CHECK (jsonb_typeof(filters) = 'object')
);

ALTER TABLE "organizations" ADD COLUMN "request_config_version" integer DEFAULT 1 NOT NULL;
ALTER TABLE "request_type_settings" ADD CONSTRAINT "request_type_settings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "request_type_settings" ADD CONSTRAINT "request_type_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_views" ADD CONSTRAINT "ticket_views_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_views" ADD CONSTRAINT "ticket_views_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_views" ADD CONSTRAINT "ticket_views_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "ticket_views_personal_key" ON "ticket_views" USING btree ("owner_user_id","name") WHERE team_id IS NULL;
CREATE UNIQUE INDEX "ticket_views_team_key" ON "ticket_views" USING btree ("team_id","name") WHERE team_id IS NOT NULL;
CREATE INDEX "ticket_views_org_idx" ON "ticket_views" USING btree ("organization_id");

-- ════════════════════════════════════════════════════════════
-- M11 관계·처분·해결 확인·OLA·승인 (2026-12-11). 테이블 정의서 18장, API 명세 22장
-- ════════════════════════════════════════════════════════════
CREATE TABLE "approval_policies" (
	"subtype_id" bigint PRIMARY KEY NOT NULL,
	"organization_id" bigint NOT NULL,
	"approver_user_id" bigint NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE "approval_requests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "approval_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"approver_user_id" bigint NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"summary" text,
	"requested_by" bigint,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"decided_by" bigint,
	"decided_at" timestamp with time zone,
	"decision_reason" text,
	CONSTRAINT "approval_requests_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "approval_requests_status_ck" CHECK (status IN ('pending', 'approved', 'rejected')),
	CONSTRAINT "approval_requests_decided_ck" CHECK ((status = 'pending') = (decided_at IS NULL)),
	CONSTRAINT "approval_requests_reason_ck" CHECK (status <> 'rejected' OR decision_reason IS NOT NULL),
	CONSTRAINT "approval_requests_text_ck" CHECK (char_length(summary) BETWEEN 1 AND 5000 AND char_length(decision_reason) BETWEEN 1 AND 2000)
);

CREATE TABLE "ola_policies" (
	"team_id" bigint PRIMARY KEY NOT NULL,
	"organization_id" bigint NOT NULL,
	"target_minutes" integer NOT NULL,
	"calendar_id" bigint,
	"is_active" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ola_policies_target_ck" CHECK (target_minutes BETWEEN 1 AND 525600)
);

CREATE TABLE "ola_spans" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ola_spans_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"ticket_id" bigint NOT NULL,
	"team_id" bigint NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"target_minutes" integer,
	"due_at" timestamp with time zone,
	"end_reason" text,
	CONSTRAINT "ola_spans_end_ck" CHECK ((ended_at IS NULL) = (end_reason IS NULL) AND (ended_at IS NULL OR ended_at >= started_at)),
	CONSTRAINT "ola_spans_reason_ck" CHECK (end_reason IN ('handoff', 'unassigned', 'resolved', 'closed')),
	CONSTRAINT "ola_spans_due_ck" CHECK ((target_minutes IS NULL) = (due_at IS NULL))
);

CREATE TABLE "resolution_policies" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "resolution_policies_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" bigint NOT NULL,
	"customer_id" bigint,
	"enabled" boolean NOT NULL,
	"days" integer NOT NULL,
	"updated_by" bigint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resolution_policies_scope_key" UNIQUE NULLS NOT DISTINCT("organization_id","customer_id"),
	CONSTRAINT "resolution_policies_days_ck" CHECK (days BETWEEN 1 AND 90)
);

CREATE TABLE "ticket_dispositions" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_dispositions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"ticket_id" bigint NOT NULL,
	"reason" text NOT NULL,
	"evidence" text NOT NULL,
	"customer_message" text,
	"primary_ticket_id" bigint,
	"approval_request_id" bigint,
	"decided_by" bigint NOT NULL,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_dispositions_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "ticket_dispositions_reason_ck" CHECK (reason IN ('already_fixed', 'config_change', 'duplicate', 'cannot_reproduce', 'approval_rejected', 'withdrawn', 'invalid')),
	CONSTRAINT "ticket_dispositions_message_ck" CHECK ((reason = 'invalid') = (customer_message IS NULL)),
	CONSTRAINT "ticket_dispositions_primary_ck" CHECK ((reason = 'duplicate') = (primary_ticket_id IS NOT NULL)),
	CONSTRAINT "ticket_dispositions_approval_ck" CHECK ((reason = 'approval_rejected') = (approval_request_id IS NOT NULL)),
	CONSTRAINT "ticket_dispositions_text_ck" CHECK (char_length(evidence) BETWEEN 1 AND 2000 AND char_length(customer_message) BETWEEN 1 AND 20000)
);

CREATE TABLE "ticket_relations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ticket_relations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"ticket_id" bigint NOT NULL,
	"target_ticket_id" bigint NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_relations_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "ticket_relations_kind_ck" CHECK (kind IN ('related', 'duplicate')),
	CONSTRAINT "ticket_relations_self_ck" CHECK (ticket_id <> target_ticket_id)
);

ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_kind_ck";
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";
ALTER TABLE "ticket_events" DROP CONSTRAINT "ticket_events_kind_ck";
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_subtype_id_service_subtypes_id_fk" FOREIGN KEY ("subtype_id") REFERENCES "public"."service_subtypes"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "approval_policies" ADD CONSTRAINT "approval_policies_approver_user_id_users_id_fk" FOREIGN KEY ("approver_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_approver_user_id_users_id_fk" FOREIGN KEY ("approver_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ola_policies" ADD CONSTRAINT "ola_policies_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ola_policies" ADD CONSTRAINT "ola_policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ola_policies" ADD CONSTRAINT "ola_policies_calendar_id_business_calendars_id_fk" FOREIGN KEY ("calendar_id") REFERENCES "public"."business_calendars"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ola_spans" ADD CONSTRAINT "ola_spans_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ola_spans" ADD CONSTRAINT "ola_spans_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "resolution_policies" ADD CONSTRAINT "resolution_policies_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "resolution_policies" ADD CONSTRAINT "resolution_policies_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "resolution_policies" ADD CONSTRAINT "resolution_policies_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_dispositions" ADD CONSTRAINT "ticket_dispositions_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_dispositions" ADD CONSTRAINT "ticket_dispositions_primary_ticket_id_tickets_id_fk" FOREIGN KEY ("primary_ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_dispositions" ADD CONSTRAINT "ticket_dispositions_approval_request_id_approval_requests_id_fk" FOREIGN KEY ("approval_request_id") REFERENCES "public"."approval_requests"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_dispositions" ADD CONSTRAINT "ticket_dispositions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_relations" ADD CONSTRAINT "ticket_relations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_relations" ADD CONSTRAINT "ticket_relations_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_relations" ADD CONSTRAINT "ticket_relations_target_ticket_id_tickets_id_fk" FOREIGN KEY ("target_ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_relations" ADD CONSTRAINT "ticket_relations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "approval_requests_pending_key" ON "approval_requests" USING btree ("ticket_id") WHERE status = 'pending';
CREATE INDEX "approval_requests_ticket_idx" ON "approval_requests" USING btree ("ticket_id","requested_at");
CREATE UNIQUE INDEX "ola_spans_open_key" ON "ola_spans" USING btree ("ticket_id") WHERE ended_at IS NULL;
CREATE INDEX "ola_spans_ticket_idx" ON "ola_spans" USING btree ("ticket_id","started_at");
CREATE INDEX "ticket_dispositions_ticket_idx" ON "ticket_dispositions" USING btree ("ticket_id");
CREATE UNIQUE INDEX "ticket_relations_pair_key" ON "ticket_relations" USING btree (least(ticket_id, target_ticket_id),greatest(ticket_id, target_ticket_id));
CREATE UNIQUE INDEX "ticket_relations_primary_key" ON "ticket_relations" USING btree ("ticket_id") WHERE kind = 'duplicate';
CREATE INDEX "ticket_relations_target_idx" ON "ticket_relations" USING btree ("target_ticket_id");
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided'));
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided'));
ALTER TABLE "ticket_events" ADD CONSTRAINT "ticket_events_kind_ck" CHECK (kind IN ('created', 'classified', 'assigned', 'status_changed', 'participant_added', 'participant_removed',
                   'project_linked', 'cycle_changed', 'task_linked', 'time_logged', 'draft_approved', 'draft_discarded',
                   'reopen_requested', 'reopen_request_dismissed', 'reminder_sent',
                   'transfer_requested', 'transfer_linked', 'transfer_failed', 'transfer_unlinked', 'issue_state_changed', 'pull_request_changed',
                   'change_set_changed', 'qa_recorded', 'deploy_verified', 'sla_warning', 'sla_breached', 'deployment_rolled_back',
                   'monitoring_alert', 'monitoring_resolved', 'problem_linked', 'problem_unlinked',
                   'relation_added', 'relation_removed', 'disposition_recorded', 'approval_requested', 'approval_decided'));

-- ════════════════════════════════════════════════════════════
-- v0.26 프로젝트 다중 저장소와 저장소 담당자 (2026-12-14). 테이블 정의서 19장, API 명세 23장
-- ════════════════════════════════════════════════════════════
CREATE TABLE "project_repositories" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "project_repositories_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" bigint NOT NULL,
	"project_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"label" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"issue_import_mode" text DEFAULT 'off' NOT NULL,
	"issue_import_value" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by" bigint,
	CONSTRAINT "project_repositories_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "project_repositories_label_ck" CHECK (char_length(label) BETWEEN 1 AND 30),
	CONSTRAINT "project_repositories_import_ck" CHECK (issue_import_mode IN ('off', 'label', 'milestone') AND (issue_import_mode = 'off' OR (issue_import_value IS NOT NULL AND char_length(issue_import_value) BETWEEN 1 AND 100))),
	CONSTRAINT "project_repositories_version_ck" CHECK (version >= 1),
	CONSTRAINT "project_repositories_removed_ck" CHECK (removed_at IS NULL OR (NOT is_default AND issue_import_mode = 'off'))
);

CREATE TABLE "project_repository_owners" (
	"organization_id" bigint NOT NULL,
	"project_repository_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"added_by" bigint,
	CONSTRAINT "project_repository_owners_project_repository_id_user_id_pk" PRIMARY KEY("project_repository_id","user_id")
);

CREATE TABLE "cycle_releases" (
	"cycle_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"deployment_record_id" bigint NOT NULL,
	"set_by" bigint NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cycle_releases_cycle_id_repository_id_pk" PRIMARY KEY("cycle_id","repository_id")
);

ALTER TABLE "change_set_refs" ADD COLUMN "repository_id" bigint;
ALTER TABLE "deploy_verifications" ADD COLUMN "repository_id" bigint;
ALTER TABLE "github_repositories" ADD CONSTRAINT "github_repositories_org_id_key" UNIQUE("organization_id","id");
ALTER TABLE "deployment_records" ADD CONSTRAINT "deployment_records_id_repo_key" UNIQUE("id","repository_id");
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_organization_id_repository_id_github_repositories_organization_id_id_fk" FOREIGN KEY ("organization_id","repository_id") REFERENCES "public"."github_repositories"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_removed_by_users_id_fk" FOREIGN KEY ("removed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "project_repository_owners" ADD CONSTRAINT "project_repository_owners_organization_id_project_repository_id_project_repositories_organization_id_id_fk" FOREIGN KEY ("organization_id","project_repository_id") REFERENCES "public"."project_repositories"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "project_repository_owners" ADD CONSTRAINT "project_repository_owners_organization_id_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "project_repository_owners" ADD CONSTRAINT "project_repository_owners_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "cycle_releases" ADD CONSTRAINT "cycle_releases_cycle_id_cycles_id_fk" FOREIGN KEY ("cycle_id") REFERENCES "public"."cycles"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "cycle_releases" ADD CONSTRAINT "cycle_releases_deployment_record_id_repository_id_deployment_records_id_repository_id_fk" FOREIGN KEY ("deployment_record_id","repository_id") REFERENCES "public"."deployment_records"("id","repository_id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "cycle_releases" ADD CONSTRAINT "cycle_releases_set_by_users_id_fk" FOREIGN KEY ("set_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "change_set_refs" ADD CONSTRAINT "change_set_refs_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_repository_id_github_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."github_repositories"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "deploy_verifications" ADD CONSTRAINT "deploy_verifications_deployment_record_id_repository_id_deployment_records_id_repository_id_fk" FOREIGN KEY ("deployment_record_id","repository_id") REFERENCES "public"."deployment_records"("id","repository_id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "project_repositories_active_key" ON "project_repositories" USING btree ("project_id","repository_id") WHERE removed_at IS NULL;
CREATE UNIQUE INDEX "project_repositories_label_key" ON "project_repositories" USING btree ("project_id",lower(label)) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX "project_repositories_default_key" ON "project_repositories" USING btree ("project_id") WHERE is_default AND removed_at IS NULL;
CREATE INDEX "project_repositories_repo_idx" ON "project_repositories" USING btree ("repository_id") WHERE removed_at IS NULL;
CREATE INDEX "project_repository_owners_user_idx" ON "project_repository_owners" USING btree ("user_id");
CREATE INDEX "cycle_releases_record_idx" ON "cycle_releases" USING btree ("deployment_record_id");
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy', 'github_account', 'task_issue_link',
                                                        'monitoring_source', 'problem', 'knowledge_article', 'project_repository'));
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_kind_ck";
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided', 'repository_assigned', 'repository_deployment'));
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided', 'repository_assigned', 'repository_deployment'));

-- 기존 값 옮기기(빈 DB에서는 아무것도 하지 않는다). 옛 컬럼은 다음 배포에서 지운다. 물리 설계 6.3
INSERT INTO "project_repositories" ("organization_id", "project_id", "repository_id", "label", "is_default", "issue_import_mode", "issue_import_value")
SELECT p.organization_id, p.id, p.repository_id, left(split_part(r.full_name, '/', 2), 30), true, p.issue_import_mode, p.issue_import_value
FROM "projects" p JOIN "github_repositories" r ON r.id = p.repository_id
WHERE p.repository_id IS NOT NULL;
INSERT INTO "cycle_releases" ("cycle_id", "repository_id", "deployment_record_id", "set_by", "set_at")
SELECT c.id, d.repository_id, c.release_record_id, c.release_set_by, c.release_set_at
FROM "cycles" c JOIN "deployment_records" d ON d.id = c.release_record_id
WHERE c.release_record_id IS NOT NULL;
UPDATE "change_set_refs" x SET "repository_id" = (
  SELECT t.repository_id FROM "github_transfers" t WHERE t.ticket_id = x.ticket_id
  ORDER BY (t.status = 'linked') DESC, t.created_at DESC, t.id DESC LIMIT 1);
UPDATE "deploy_verifications" v SET "repository_id" = COALESCE(
  (SELECT d.repository_id FROM "deployment_records" d WHERE d.id = v.deployment_record_id),
  (SELECT t.repository_id FROM "github_transfers" t WHERE t.ticket_id = v.ticket_id
   ORDER BY (t.status = 'linked') DESC, t.created_at DESC, t.id DESC LIMIT 1));
ALTER TABLE "change_set_refs" ALTER COLUMN "repository_id" SET NOT NULL;
ALTER TABLE "deploy_verifications" ALTER COLUMN "repository_id" SET NOT NULL;

-- ════════════════════════════════════════════════════════════
-- v0.27 서비스 리포트, 답변 템플릿, 외부 알림 채널 (2026-12-14). 테이블 정의서 20장, API 명세 24장
-- ════════════════════════════════════════════════════════════
CREATE TABLE "channel_deliveries" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "channel_deliveries_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"channel_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"ticket_id" bigint,
	"payload" jsonb NOT NULL,
	"dedupe_key" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "channel_deliveries_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "channel_deliveries_status_ck" CHECK (status IN ('queued', 'sent', 'failed')),
	CONSTRAINT "channel_deliveries_attempts_ck" CHECK (attempts >= 0),
	CONSTRAINT "channel_deliveries_error_ck" CHECK (char_length(last_error) <= 500),
	CONSTRAINT "channel_deliveries_dedupe_ck" CHECK (char_length(dedupe_key) BETWEEN 1 AND 200),
	CONSTRAINT "channel_deliveries_sent_ck" CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);

CREATE TABLE "notification_channels" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "notification_channels_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"format" text NOT NULL,
	"url_sealed" text NOT NULL,
	"url_host" text NOT NULL,
	"secret_sealed" text,
	"events" text[] NOT NULL,
	"team_id" bigint,
	"project_id" bigint,
	"is_active" boolean DEFAULT true NOT NULL,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"auto_disabled_at" timestamp with time zone,
	"last_sent_at" timestamp with time zone,
	"last_failed_at" timestamp with time zone,
	"last_error" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "notification_channels_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "notification_channels_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "notification_channels_name_ck" CHECK (char_length(name) BETWEEN 1 AND 60),
	CONSTRAINT "notification_channels_format_ck" CHECK (format IN ('slack', 'json') AND (format = 'json') = (secret_sealed IS NOT NULL)),
	CONSTRAINT "notification_channels_host_ck" CHECK (char_length(url_host) BETWEEN 1 AND 255),
	CONSTRAINT "notification_channels_events_ck" CHECK (cardinality(events) BETWEEN 1 AND 8 AND events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment']::text[]),
	CONSTRAINT "notification_channels_failures_ck" CHECK (consecutive_failures >= 0 AND version >= 1),
	CONSTRAINT "notification_channels_error_ck" CHECK (char_length(last_error) <= 500),
	CONSTRAINT "notification_channels_disabled_ck" CHECK (auto_disabled_at IS NULL OR NOT is_active),
	CONSTRAINT "notification_channels_archived_ck" CHECK (archived_at IS NULL OR NOT is_active)
);

CREATE TABLE "reply_templates" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "reply_templates_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"scope" text NOT NULL,
	"owner_user_id" bigint,
	"name" text NOT NULL,
	"body" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" bigint NOT NULL,
	"updated_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	"archived_by" bigint,
	CONSTRAINT "reply_templates_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "reply_templates_scope_ck" CHECK (scope IN ('shared', 'personal') AND (scope = 'personal') = (owner_user_id IS NOT NULL)),
	CONSTRAINT "reply_templates_name_ck" CHECK (char_length(name) BETWEEN 1 AND 80),
	CONSTRAINT "reply_templates_body_ck" CHECK (char_length(body) BETWEEN 1 AND 20000),
	CONSTRAINT "reply_templates_version_ck" CHECK (version >= 1)
);

ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";
ALTER TABLE "channel_deliveries" ADD CONSTRAINT "channel_deliveries_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "channel_deliveries" ADD CONSTRAINT "channel_deliveries_organization_id_channel_id_notification_channels_organization_id_id_fk" FOREIGN KEY ("organization_id","channel_id") REFERENCES "public"."notification_channels"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_organization_id_team_id_teams_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."teams"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_archived_by_users_id_fk" FOREIGN KEY ("archived_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "reply_templates" ADD CONSTRAINT "reply_templates_organization_id_owner_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","owner_user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;
CREATE UNIQUE INDEX "channel_deliveries_dedupe_key" ON "channel_deliveries" USING btree ("channel_id","dedupe_key") WHERE dedupe_key IS NOT NULL;
CREATE INDEX "channel_deliveries_channel_idx" ON "channel_deliveries" USING btree ("channel_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);
CREATE INDEX "channel_deliveries_failed_idx" ON "channel_deliveries" USING btree ("organization_id","created_at") WHERE status = 'failed';
CREATE UNIQUE INDEX "notification_channels_name_key" ON "notification_channels" USING btree ("organization_id",lower(name)) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX "reply_templates_shared_name_key" ON "reply_templates" USING btree ("organization_id",lower(name)) WHERE scope = 'shared' AND archived_at IS NULL;
CREATE UNIQUE INDEX "reply_templates_personal_name_key" ON "reply_templates" USING btree ("owner_user_id",lower(name)) WHERE scope = 'personal' AND archived_at IS NULL;
CREATE INDEX "reply_templates_org_idx" ON "reply_templates" USING btree ("organization_id") WHERE archived_at IS NULL;
CREATE INDEX "tickets_created_idx" ON "tickets" USING btree ("organization_id","created_at");
CREATE INDEX "tickets_resolved_idx" ON "tickets" USING btree ("organization_id","resolved_at") WHERE resolved_at IS NOT NULL;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy', 'github_account', 'task_issue_link',
                                                        'monitoring_source', 'problem', 'knowledge_article', 'project_repository', 'reply_template', 'notification_channel'));

-- 저장소별 배포 환경 브랜치와 릴리스 계획
CREATE TABLE "repository_release_plans" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "repository_release_plans_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"project_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"environment" text NOT NULL,
	"source_branch" text NOT NULL,
	"target_branch" text NOT NULL,
	"name" text NOT NULL,
	"notes" text NOT NULL,
	"branches" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repository_release_plans_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "repository_release_plans_name_key" UNIQUE("project_id","repository_id","environment","name"),
	CONSTRAINT "repository_release_plans_environment_ck" CHECK (environment IN ('stage', 'prod')),
	CONSTRAINT "repository_release_plans_refs_ck" CHECK (char_length(source_branch) BETWEEN 1 AND 255 AND char_length(target_branch) BETWEEN 1 AND 255 AND source_branch <> target_branch),
	CONSTRAINT "repository_release_plans_text_ck" CHECK (char_length(name) BETWEEN 1 AND 100 AND char_length(notes) <= 12000),
	CONSTRAINT "repository_release_plans_branches_ck" CHECK (CASE WHEN jsonb_typeof(branches) = 'array' THEN jsonb_array_length(branches) BETWEEN 1 AND 50 ELSE false END),
	CONSTRAINT "repository_release_plans_version_ck" CHECK (version >= 1)
);


ALTER TABLE "project_repositories" ADD COLUMN "dev_branch" text;

ALTER TABLE "project_repositories" ADD COLUMN "stage_branch" text;

ALTER TABLE "project_repositories" ADD COLUMN "prod_branch" text;

ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_organization_id_repository_id_github_repositories_organization_id_id_fk" FOREIGN KEY ("organization_id","repository_id") REFERENCES "public"."github_repositories"("organization_id","id") ON DELETE no action ON UPDATE no action;

CREATE INDEX "repository_release_plans_created_idx" ON "repository_release_plans" USING btree ("project_id","repository_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);

ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_release_branches_ck" CHECK ((dev_branch IS NULL AND stage_branch IS NULL AND prod_branch IS NULL)
        OR (num_nonnulls(dev_branch, stage_branch, prod_branch) = 3
          AND char_length(dev_branch) BETWEEN 1 AND 255 AND char_length(stage_branch) BETWEEN 1 AND 255 AND char_length(prod_branch) BETWEEN 1 AND 255
          AND dev_branch <> stage_branch AND dev_branch <> prod_branch AND stage_branch <> prod_branch));

-- 릴리스 계획 QA·승격·배포 근거
CREATE TABLE "release_plan_deployments" (
	"plan_id" bigint NOT NULL,
	"repository_id" bigint NOT NULL,
	"deployment_id" bigint NOT NULL,
	"scope_version" integer NOT NULL,
	"branches" jsonb NOT NULL,
	"evidence" text,
	"linked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "release_plan_deployments_plan_id_deployment_id_pk" PRIMARY KEY("plan_id","deployment_id"),
	CONSTRAINT "release_plan_deployments_scope_ck" CHECK (scope_version >= 1),
	CONSTRAINT "release_plan_deployments_evidence_ck" CHECK (char_length(evidence) BETWEEN 1 AND 1000)
);


ALTER TABLE "repository_release_plans" DROP CONSTRAINT "repository_release_plans_refs_ck";

ALTER TABLE "repository_release_plans" DROP CONSTRAINT "repository_release_plans_branches_ck";

ALTER TABLE "repository_release_plans" DROP CONSTRAINT "repository_release_plans_version_ck";

ALTER TABLE "repository_release_plans" ADD COLUMN "references" jsonb DEFAULT '[]'::jsonb NOT NULL;

ALTER TABLE "repository_release_plans" ADD COLUMN "kind" text DEFAULT 'standard' NOT NULL;

ALTER TABLE "repository_release_plans" ADD COLUMN "group_name" text;

ALTER TABLE "repository_release_plans" ADD COLUMN "deployment_environment" text;

ALTER TABLE "repository_release_plans" ADD COLUMN "promotion" jsonb;

ALTER TABLE "repository_release_plans" ADD COLUMN "qa" jsonb;

ALTER TABLE "repository_release_plans" ADD COLUMN "scope_version" integer DEFAULT 1 NOT NULL;

ALTER TABLE "repository_release_plans" ADD COLUMN "merge_back_branch" text;

ALTER TABLE "repository_release_plans" ADD COLUMN "merge_back" jsonb;

ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_id_repo_key" UNIQUE("id","repository_id");

ALTER TABLE "release_plan_deployments" ADD CONSTRAINT "release_plan_deployments_plan_id_repository_id_repository_release_plans_id_repository_id_fk" FOREIGN KEY ("plan_id","repository_id") REFERENCES "public"."repository_release_plans"("id","repository_id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "release_plan_deployments" ADD CONSTRAINT "release_plan_deployments_deployment_id_repository_id_deployment_records_id_repository_id_fk" FOREIGN KEY ("deployment_id","repository_id") REFERENCES "public"."deployment_records"("id","repository_id") ON DELETE no action ON UPDATE no action;

CREATE INDEX "release_plan_deployments_record_idx" ON "release_plan_deployments" USING btree ("deployment_id");

CREATE UNIQUE INDEX "repository_release_plans_group_key" ON "repository_release_plans" USING btree ("project_id","group_name","repository_id","environment") WHERE group_name IS NOT NULL;

ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_group_ck" CHECK (char_length(group_name) BETWEEN 1 AND 100);

ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_deploy_env_ck" CHECK (char_length(deployment_environment) BETWEEN 1 AND 100);

ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_promotion_ck" CHECK (promotion IS NULL OR (kind = 'standard' AND environment = 'prod'));

ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_refs_ck" CHECK (char_length(source_branch) BETWEEN 1 AND 255 AND char_length(target_branch) BETWEEN 1 AND 255
      AND ((kind = 'standard' AND source_branch <> target_branch AND merge_back_branch IS NULL AND merge_back IS NULL)
        OR (kind = 'hotfix' AND environment = 'prod' AND source_branch = target_branch
          AND merge_back_branch IS NOT NULL AND char_length(merge_back_branch) BETWEEN 1 AND 255 AND merge_back_branch <> source_branch AND promotion IS NULL)));

ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_branches_ck" CHECK (CASE WHEN jsonb_typeof(branches) = 'array' AND jsonb_typeof("references") = 'array'
      THEN jsonb_array_length(branches) <= 50 AND jsonb_array_length("references") <= 20
        AND jsonb_array_length(branches) + jsonb_array_length("references") >= 1 ELSE false END);

ALTER TABLE "repository_release_plans" ADD CONSTRAINT "repository_release_plans_version_ck" CHECK (version >= 1 AND scope_version >= 1);
CREATE TABLE "work_channel_mentions" (
	"message_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	CONSTRAINT "work_channel_mentions_message_id_user_id_pk" PRIMARY KEY("message_id","user_id")
);

CREATE TABLE "work_channel_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "work_channel_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"channel_id" bigint NOT NULL,
	"parent_id" bigint,
	"author_id" bigint,
	"ticket_id" bigint,
	"event" text,
	"source_path" text,
	"dedupe_key" text,
	"body" text NOT NULL,
	"pinned_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_channel_messages_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "work_channel_messages_channel_id_key" UNIQUE("channel_id","id"),
	CONSTRAINT "work_channel_messages_body_ck" CHECK (char_length(body) BETWEEN 1 AND 4000),
	CONSTRAINT "work_channel_messages_origin_ck" CHECK ((event IS NULL AND author_id IS NOT NULL AND source_path IS NULL)
    OR (event = ANY(ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment']::text[]) AND author_id IS NULL AND source_path IS NOT NULL AND parent_id IS NULL))
);

CREATE TABLE "work_channel_receipts" (
	"message_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"read_at" timestamp with time zone,
	"acknowledged_at" timestamp with time zone,
	CONSTRAINT "work_channel_receipts_message_id_user_id_pk" PRIMARY KEY("message_id","user_id")
);

CREATE TABLE "work_channel_subscriptions" (
	"channel_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"mode" text NOT NULL,
	"events" text[] NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_channel_subscriptions_channel_id_user_id_pk" PRIMARY KEY("channel_id","user_id"),
	CONSTRAINT "work_channel_subscriptions_mode_ck" CHECK (mode IN ('all', 'mentions', 'selected', 'muted')),
	CONSTRAINT "work_channel_subscriptions_events_ck" CHECK (events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment']::text[])
);

CREATE TABLE "work_channels" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "work_channels_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"team_id" bigint,
	"project_id" bigint,
	"events" text[] NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "work_channels_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "work_channels_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "work_channels_scope_ck" CHECK (num_nonnulls(team_id, project_id) <= 1),
	CONSTRAINT "work_channels_name_ck" CHECK (char_length(name) BETWEEN 1 AND 60 AND char_length(description) <= 400),
	CONSTRAINT "work_channels_events_ck" CHECK (events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment']::text[])
);

ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";
ALTER TABLE "work_channel_mentions" ADD CONSTRAINT "work_channel_mentions_message_id_work_channel_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."work_channel_messages"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "work_channel_mentions" ADD CONSTRAINT "work_channel_mentions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "work_channel_messages" ADD CONSTRAINT "work_channel_messages_organization_id_channel_id_work_channels_organization_id_id_fk" FOREIGN KEY ("organization_id","channel_id") REFERENCES "public"."work_channels"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "work_channel_messages" ADD CONSTRAINT "work_channel_messages_organization_id_author_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","author_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "work_channel_messages" ADD CONSTRAINT "work_channel_messages_channel_id_parent_id_work_channel_messages_channel_id_id_fk" FOREIGN KEY ("channel_id","parent_id") REFERENCES "public"."work_channel_messages"("channel_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "work_channel_messages" ADD CONSTRAINT "work_channel_messages_organization_id_ticket_id_tickets_organization_id_id_fk" FOREIGN KEY ("organization_id","ticket_id") REFERENCES "public"."tickets"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "work_channel_receipts" ADD CONSTRAINT "work_channel_receipts_message_id_work_channel_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."work_channel_messages"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "work_channel_receipts" ADD CONSTRAINT "work_channel_receipts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "work_channel_subscriptions" ADD CONSTRAINT "work_channel_subscriptions_channel_id_work_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."work_channels"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "work_channel_subscriptions" ADD CONSTRAINT "work_channel_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "work_channels" ADD CONSTRAINT "work_channels_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "work_channels" ADD CONSTRAINT "work_channels_organization_id_team_id_teams_organization_id_id_fk" FOREIGN KEY ("organization_id","team_id") REFERENCES "public"."teams"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "work_channels" ADD CONSTRAINT "work_channels_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "work_channel_mentions_user_idx" ON "work_channel_mentions" USING btree ("user_id","message_id");
CREATE UNIQUE INDEX "work_channel_messages_dedupe_key" ON "work_channel_messages" USING btree ("channel_id","dedupe_key") WHERE dedupe_key IS NOT NULL;
CREATE INDEX "work_channel_messages_thread_idx" ON "work_channel_messages" USING btree ("channel_id","parent_id","created_at","id");
CREATE UNIQUE INDEX "work_channels_name_key" ON "work_channels" USING btree ("organization_id",lower("name")) WHERE archived_at IS NULL;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy', 'github_account', 'task_issue_link',
                                                        'monitoring_source', 'problem', 'knowledge_article', 'project_repository', 'reply_template', 'notification_channel', 'work_channel'));CREATE TABLE "direct_conversations" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "direct_conversations_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"participant_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "direct_conversations_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "direct_conversations_org_id_key" UNIQUE("organization_id","id"),
	CONSTRAINT "direct_conversations_participants_key" UNIQUE("organization_id","participant_key")
);

CREATE TABLE "direct_messages" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "direct_messages_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" bigint NOT NULL,
	"author_id" bigint NOT NULL,
	"client_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "direct_messages_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "direct_messages_conversation_id_key" UNIQUE("conversation_id","id"),
	CONSTRAINT "direct_messages_client_key" UNIQUE("conversation_id","author_id","client_id"),
	CONSTRAINT "direct_messages_body_ck" CHECK (char_length(body) BETWEEN 1 AND 4000)
);

CREATE TABLE "direct_participants" (
	"organization_id" bigint NOT NULL,
	"conversation_id" bigint NOT NULL,
	"user_id" bigint NOT NULL,
	"last_read_message_id" bigint,
	CONSTRAINT "direct_participants_conversation_id_user_id_pk" PRIMARY KEY("conversation_id","user_id")
);

ALTER TABLE "direct_conversations" ADD CONSTRAINT "direct_conversations_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "direct_messages" ADD CONSTRAINT "direct_messages_conversation_id_author_id_direct_participants_conversation_id_user_id_fk" FOREIGN KEY ("conversation_id","author_id") REFERENCES "public"."direct_participants"("conversation_id","user_id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "direct_participants" ADD CONSTRAINT "direct_participants_organization_id_conversation_id_direct_conversations_organization_id_id_fk" FOREIGN KEY ("organization_id","conversation_id") REFERENCES "public"."direct_conversations"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "direct_participants" ADD CONSTRAINT "direct_participants_organization_id_user_id_users_organization_id_id_fk" FOREIGN KEY ("organization_id","user_id") REFERENCES "public"."users"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "direct_participants" ADD CONSTRAINT "direct_participants_conversation_id_last_read_message_id_direct_messages_conversation_id_id_fk" FOREIGN KEY ("conversation_id","last_read_message_id") REFERENCES "public"."direct_messages"("conversation_id","id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "direct_participants_user_idx" ON "direct_participants" USING btree ("user_id","conversation_id");

-- 0027_project_deployment_refs
ALTER TABLE "deployment_records" ADD COLUMN "deployment_ref" text;
WITH refs AS (
  SELECT DISTINCT ON (installation_id, repo_id, subject #>> '{status,id}')
    installation_id, repo_id, subject #>> '{status,id}' AS status_id,
    left(subject #>> '{deployment,ref}', 255) AS deployment_ref
  FROM webhook_deliveries
  WHERE event = 'deployment_status' AND status = 'processed'
    AND subject #>> '{status,id}' IS NOT NULL
    AND nullif(subject #>> '{deployment,ref}', '') IS NOT NULL
  ORDER BY installation_id, repo_id, subject #>> '{status,id}', received_at DESC, id DESC
)
UPDATE deployment_records AS deployment
SET deployment_ref = refs.deployment_ref
FROM refs
JOIN github_repositories AS repository ON repository.repo_id = refs.repo_id
JOIN github_installations AS installation ON installation.id = repository.installation_ref
  AND installation.installation_id = refs.installation_id
WHERE deployment.repository_id = repository.id
  AND deployment.external_id = 'deployment_status:' || refs.status_id;

ALTER TABLE "deployment_records" ADD CONSTRAINT "deployment_records_ref_ck" CHECK (char_length(deployment_ref) BETWEEN 1 AND 255);

-- 0028_ticket_work_phase
ALTER TABLE "time_entries" ADD COLUMN "phase" text;
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_phase_ck" CHECK (phase IN ('analysis', 'implementation', 'verification', 'deployment', 'other'));

-- 0029_project_workspace
CREATE TABLE "project_automation_runs" (
	"ticket_id" bigint NOT NULL,
	"event" text NOT NULL,
	"revision" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_automation_runs_ticket_id_event_revision_pk" PRIMARY KEY("ticket_id","event","revision")
);

CREATE TABLE "ticket_satisfaction" (
	"ticket_id" bigint NOT NULL,
	"reopen_count" integer NOT NULL,
	"submitted_by" bigint NOT NULL,
	"rating" integer NOT NULL,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_satisfaction_ticket_id_reopen_count_pk" PRIMARY KEY("ticket_id","reopen_count"),
	CONSTRAINT "ticket_satisfaction_rating_ck" CHECK ("ticket_satisfaction"."rating" BETWEEN 1 AND 5),
	CONSTRAINT "ticket_satisfaction_comment_ck" CHECK (char_length("ticket_satisfaction"."comment") <= 1000)
);

ALTER TABLE "notification_channels" DROP CONSTRAINT "notification_channels_events_ck";
ALTER TABLE "notification_settings" DROP CONSTRAINT "notification_settings_kind_ck";
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_ck";
ALTER TABLE "work_channel_messages" DROP CONSTRAINT "work_channel_messages_origin_ck";
ALTER TABLE "work_channel_subscriptions" DROP CONSTRAINT "work_channel_subscriptions_events_ck";
ALTER TABLE "work_channels" DROP CONSTRAINT "work_channels_events_ck";
ALTER TABLE "projects" ADD COLUMN "qa_date" date;
ALTER TABLE "projects" ADD COLUMN "release_date" date;
ALTER TABLE "request_type_settings" ADD COLUMN "conditional_fields" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "tasks" ADD COLUMN "parent_ticket_id" bigint;
ALTER TABLE "tasks" ADD COLUMN "predecessor_id" bigint;
ALTER TABLE "tickets" ADD COLUMN "estimated_minutes" integer;
ALTER TABLE "project_automation_runs" ADD CONSTRAINT "project_automation_runs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_satisfaction" ADD CONSTRAINT "ticket_satisfaction_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "ticket_satisfaction" ADD CONSTRAINT "ticket_satisfaction_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_predecessor_id_tasks_project_id_id_fk" FOREIGN KEY ("project_id","predecessor_id") REFERENCES "public"."tasks"("project_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_project_id_key" UNIQUE("project_id","id");
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_parent_ticket_id_tickets_project_id_id_fk" FOREIGN KEY ("project_id","parent_ticket_id") REFERENCES "public"."tickets"("project_id","id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "tasks_parent_ticket_idx" ON "tasks" USING btree ("parent_ticket_id") WHERE parent_ticket_id IS NOT NULL;
ALTER TABLE "notification_channels" ADD CONSTRAINT "notification_channels_events_ck" CHECK (cardinality(events) BETWEEN 1 AND 10 AND events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing']::text[]);
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided', 'repository_assigned', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing'));
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_ck" CHECK (kind IN ('ticket_created', 'ticket_assigned', 'mentioned', 'requester_replied', 'reopen_requested', 'draft_created', 'task_assigned', 'participant_added', 'public_reply', 'resolved', 'waiting_reminder', 'closed_no_response', 'transfer_failed', 'mail_held', 'ticket_received', 'sla_warning', 'sla_breached', 'approval_requested', 'approval_decided', 'repository_assigned', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing'));
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_predecessor_ck" CHECK ("tasks"."predecessor_id" <> "tasks"."id");
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_estimated_minutes_ck" CHECK ("tickets"."estimated_minutes" > 0);
ALTER TABLE "work_channel_messages" ADD CONSTRAINT "work_channel_messages_origin_ck" CHECK ((event IS NULL AND author_id IS NOT NULL AND source_path IS NULL)
    OR (event = ANY(ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing']::text[]) AND author_id IS NULL AND source_path IS NOT NULL AND parent_id IS NULL));
ALTER TABLE "work_channel_subscriptions" ADD CONSTRAINT "work_channel_subscriptions_events_ck" CHECK (events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing']::text[]);
ALTER TABLE "work_channels" ADD CONSTRAINT "work_channels_events_ck" CHECK (events <@ ARRAY['ticket_created', 'sla_warning', 'sla_breached', 'reopen_requested', 'approval_requested', 'transfer_failed', 'mail_held', 'repository_deployment', 'project_qa_ready', 'deployment_confirmation_missing']::text[]);

ALTER TABLE "github_transfers" ADD COLUMN "triage_run_id" bigint;
ALTER TABLE "github_transfers" ADD COLUMN "routing_reason" text;
ALTER TABLE "project_repositories" ADD COLUMN "routing_notes" text;
ALTER TABLE "transfer_previews" ADD COLUMN "triage_run_id" bigint;
ALTER TABLE "transfer_previews" ADD COLUMN "routing_reason" text;
ALTER TABLE "triage_runs" ADD COLUMN "analysis" jsonb;
ALTER TABLE "github_transfers" ADD CONSTRAINT "github_transfers_triage_run_id_triage_runs_id_fk" FOREIGN KEY ("triage_run_id") REFERENCES "public"."triage_runs"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "transfer_previews" ADD CONSTRAINT "transfer_previews_triage_run_id_triage_runs_id_fk" FOREIGN KEY ("triage_run_id") REFERENCES "public"."triage_runs"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "project_repositories" ADD CONSTRAINT "project_repositories_routing_notes_ck" CHECK (char_length(routing_notes) <= 1000);

CREATE TABLE "ops_automation_rules" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ops_automation_rules_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" bigint NOT NULL,
	"project_id" bigint,
	"recipient_id" bigint NOT NULL,
	"name" text NOT NULL,
	"trigger" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ops_automation_rules_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "ops_automation_rules_trigger_ck" CHECK (trigger IN ('sla_unassigned', 'ready_for_qa')),
	CONSTRAINT "ops_automation_rules_name_ck" CHECK (char_length(name) BETWEEN 1 AND 80)
);


CREATE TABLE "ops_automation_runs" (
	"rule_id" bigint NOT NULL,
	"ticket_id" bigint NOT NULL,
	"revision" text NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ops_automation_runs_rule_id_ticket_id_revision_pk" PRIMARY KEY("rule_id","ticket_id","revision"),
	CONSTRAINT "ops_automation_runs_status_ck" CHECK (status IN ('sent', 'skipped', 'failed'))
);


CREATE TABLE "ticket_release_updates" (
	"ticket_id" bigint NOT NULL,
	"change_set_version" integer NOT NULL,
	"version_name" text NOT NULL,
	"summary" text NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_by" bigint NOT NULL,
	"deployment_ids" bigint[] NOT NULL,
	CONSTRAINT "ticket_release_updates_ticket_id_change_set_version_pk" PRIMARY KEY("ticket_id","change_set_version"),
	CONSTRAINT "ticket_release_updates_text_ck" CHECK (char_length(version_name) BETWEEN 1 AND 100 AND char_length(summary) BETWEEN 1 AND 2000)
);


ALTER TABLE "tickets" ADD COLUMN "intake_reviewed_at" timestamp with time zone;

ALTER TABLE "ops_automation_rules" ADD CONSTRAINT "ops_automation_rules_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "ops_automation_rules" ADD CONSTRAINT "ops_automation_rules_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "ops_automation_rules" ADD CONSTRAINT "ops_automation_rules_recipient_id_users_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "ops_automation_runs" ADD CONSTRAINT "ops_automation_runs_rule_id_ops_automation_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."ops_automation_rules"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "ops_automation_runs" ADD CONSTRAINT "ops_automation_runs_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "ticket_release_updates" ADD CONSTRAINT "ticket_release_updates_ticket_id_tickets_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "public"."tickets"("id") ON DELETE no action ON UPDATE no action;

ALTER TABLE "ticket_release_updates" ADD CONSTRAINT "ticket_release_updates_published_by_users_id_fk" FOREIGN KEY ("published_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;

CREATE INDEX "ops_automation_rules_org_idx" ON "ops_automation_rules" USING btree ("organization_id");

CREATE INDEX "ops_automation_runs_rule_time_idx" ON "ops_automation_runs" USING btree ("rule_id","occurred_at" DESC NULLS LAST);

CREATE INDEX "ticket_release_updates_published_idx" ON "ticket_release_updates" USING btree ("ticket_id","published_at" DESC NULLS LAST);

CREATE INDEX "tickets_intake_pending_idx" ON "tickets" USING btree ("organization_id","created_at") WHERE intake_reviewed_at IS NULL AND status NOT IN ('resolved', 'closed');

CREATE TABLE "task_sources" (
	"project_id" bigint NOT NULL,
	"task_id" bigint NOT NULL,
	"url" text NOT NULL,
	"title" text NOT NULL,
	CONSTRAINT "task_sources_project_id_url_pk" PRIMARY KEY("project_id","url")
);

CREATE TABLE "task_work_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "task_work_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"task_id" bigint NOT NULL,
	"actor_id" bigint NOT NULL,
	"detail" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_work_events_public_id_unique" UNIQUE("public_id")
);

ALTER TABLE "task_sources" ADD CONSTRAINT "task_sources_project_id_task_id_tasks_project_id_id_fk" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."tasks"("project_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "task_work_events" ADD CONSTRAINT "task_work_events_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "task_work_events" ADD CONSTRAINT "task_work_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "task_sources_task_idx" ON "task_sources" USING btree ("task_id");
CREATE INDEX "task_work_events_task_idx" ON "task_work_events" USING btree ("task_id","id");

CREATE TABLE "customer_projects" (
	"organization_id" bigint NOT NULL,
	"customer_id" bigint NOT NULL,
	"project_id" bigint NOT NULL,
	CONSTRAINT "customer_projects_customer_id_project_id_pk" PRIMARY KEY("customer_id","project_id")
);
ALTER TABLE "customer_projects" ADD CONSTRAINT "customer_projects_organization_id_customer_id_customers_organization_id_id_fk" FOREIGN KEY ("organization_id","customer_id") REFERENCES "public"."customers"("organization_id","id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "customer_projects" ADD CONSTRAINT "customer_projects_organization_id_project_id_projects_organization_id_id_fk" FOREIGN KEY ("organization_id","project_id") REFERENCES "public"."projects"("organization_id","id") ON DELETE no action ON UPDATE no action;

CREATE TABLE "agent_jobs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "agent_jobs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"agent_id" bigint NOT NULL,
	"task_id" bigint NOT NULL,
	"version" integer NOT NULL,
	"spec" jsonb NOT NULL,
	"state" text NOT NULL,
	"report" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_jobs_public_id_unique" UNIQUE("public_id")
);

CREATE TABLE "local_agents" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "local_agents_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"user_id" bigint NOT NULL,
	"token_id" bigint NOT NULL,
	"info" jsonb NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "local_agents_public_id_unique" UNIQUE("public_id")
);

ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_agent_id_local_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."local_agents"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "local_agents" ADD CONSTRAINT "local_agents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "local_agents" ADD CONSTRAINT "local_agents_token_id_api_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."api_tokens"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "agent_jobs_task_idx" ON "agent_jobs" USING btree ("task_id","id");
CREATE INDEX "agent_jobs_agent_idx" ON "agent_jobs" USING btree ("agent_id","state");
CREATE UNIQUE INDEX "agent_jobs_busy" ON "agent_jobs" USING btree ("agent_id") WHERE state IN ('queued','running','stopping');
CREATE INDEX "local_agents_user_idx" ON "local_agents" USING btree ("user_id","seen_at");

-- 정합성과 주기 정리(마이그레이션 0003·0004, 물리 설계 5.2)
-- 같은 조직의 활성 프로젝트는 이름이 겹치지 않는다. 서비스의 사전 확인 사이에 끼어든 요청도 이 인덱스가 막는다.
CREATE UNIQUE INDEX "projects_org_name_key" ON "projects" USING btree ("organization_id","name") WHERE is_active;
-- 워커가 주기적으로 찾는 대상: 해결 뒤 무응답 종료(18.3), 처리 도중 멈춘 이관·작업 이슈(10.1·15.6)
CREATE INDEX "tickets_resolved_sweep_idx" ON "tickets" USING btree ("resolved_at") WHERE status = 'resolved';
CREATE INDEX "github_transfers_in_progress_idx" ON "github_transfers" USING btree ("last_attempt_at") WHERE status = 'in_progress';
CREATE INDEX "task_issue_links_in_progress_idx" ON "task_issue_links" USING btree ("last_attempt_at") WHERE status = 'in_progress';
-- 발송을 시도 중인 워커가 잡은 시각(코드·상태 정의서 8.2). 잡힌 동안에는 다른 작업이 같은 메일을 보내지 않는다.
ALTER TABLE "mail_deliveries" ADD COLUMN "claimed_at" timestamp with time zone;
-- 로컬 에이전트 실행 상태(코드·상태 정의서 21.3)
ALTER TABLE "agent_jobs" ADD CONSTRAINT "agent_jobs_state_ck" CHECK (state IN ('queued', 'running', 'stopping', 'success', 'failed', 'cancelled'));
-- 보존 기간이 지난 행은 워커의 정리 작업이 지운다. 앱 계정에 그 테이블의 DELETE 권한을 준다.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT DELETE ON request_keys, worker_heartbeats, mail_deliveries, notifications, check_runs, local_agents, agent_jobs TO unknot_app;
  END IF;
END $$;

-- 외부 서비스 연결(마이그레이션 0005, 코드·상태 정의서 22장)
CREATE TABLE "service_connections" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "service_connections_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"organization_id" bigint NOT NULL,
	"service" text NOT NULL,
	"config" jsonb NOT NULL,
	"secret_sealed" text,
	"version" integer DEFAULT 1 NOT NULL,
	"checked_at" timestamp with time zone,
	"check_error" text,
	"updated_by" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_connections_service_key" UNIQUE("organization_id","service"),
	CONSTRAINT "service_connections_service_ck" CHECK (service IN ('github', 'jira', 'anthropic')),
	CONSTRAINT "service_connections_version_ck" CHECK (version >= 1),
	CONSTRAINT "service_connections_error_ck" CHECK (check_error IN ('rejected', 'model', 'unreachable', 'unreadable'))
);

ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_target_ck";
ALTER TABLE "projects" ADD COLUMN "jira_keys" text[] DEFAULT '{}'::text[] NOT NULL;
ALTER TABLE "service_connections" ADD CONSTRAINT "service_connections_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "service_connections" ADD CONSTRAINT "service_connections_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_target_ck" CHECK (target_type IN ('user', 'session', 'invitation', 'customer', 'team',
                                                        'request_form', 'ticket', 'organization', 'api_token', 'project', 'widget',
                                                        'task', 'cycle', 'assignment_rule', 'time_entry', 'reply_draft',
                                                        'github_installation', 'github_transfer', 'mailbox', 'inbound_mail', 'business_calendar', 'sla_policy', 'github_account', 'task_issue_link',
                                                        'monitoring_source', 'problem', 'knowledge_article', 'project_repository', 'reply_template', 'notification_channel', 'work_channel', 'service_connection'));
ALTER TABLE "projects" ADD CONSTRAINT "projects_jira_keys_ck" CHECK (cardinality(jira_keys) <= 20);
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT SELECT, INSERT, UPDATE ON service_connections TO unknot_app;
    GRANT USAGE, SELECT ON SEQUENCE service_connections_id_seq TO unknot_app;
  END IF;
END $$;

-- 본인의 Jira 계정(마이그레이션 0006, 코드·상태 정의서 24장)
CREATE TABLE "jira_accounts" (
	"user_id" bigint PRIMARY KEY NOT NULL,
	"organization_id" bigint NOT NULL,
	"site" text NOT NULL,
	"email" text NOT NULL,
	"account_id" text NOT NULL,
	"account_name" text NOT NULL,
	"token_sealed" text NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jira_accounts_account_key" UNIQUE("organization_id","account_id")
);

ALTER TABLE "jira_accounts" ADD CONSTRAINT "jira_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "jira_accounts" ADD CONSTRAINT "jira_accounts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON jira_accounts TO unknot_app;
  END IF;
END $$;

-- 로컬 에이전트를 켠 PC와 저장소 폴더(마이그레이션 0008, 코드·상태 정의서 21.4)
CREATE TABLE "local_pcs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "local_pcs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"public_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"user_id" bigint NOT NULL,
	"token_id" bigint NOT NULL,
	"info" jsonb NOT NULL,
	"request" jsonb,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "local_pcs_public_id_unique" UNIQUE("public_id")
);

ALTER TABLE "local_pcs" ADD CONSTRAINT "local_pcs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
ALTER TABLE "local_pcs" ADD CONSTRAINT "local_pcs_token_id_api_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."api_tokens"("id") ON DELETE no action ON UPDATE no action;
CREATE INDEX "local_pcs_user_idx" ON "local_pcs" USING btree ("user_id","seen_at");
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'unknot_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON local_pcs TO unknot_app;
    GRANT USAGE, SELECT ON SEQUENCE local_pcs_id_seq TO unknot_app;
  END IF;
END $$;
