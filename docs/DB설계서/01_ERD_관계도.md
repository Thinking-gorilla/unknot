# unknot 논리 ERD

[기능 명세서](../FSD.md)와 [화면 설계서](../SCREEN-DESIGN.md)에서 뽑은 테이블의 관계다. 설계는 개발 단계(M1~M11)를 따라 채운다. **지금은 M1(접근 권한과 접수) 범위의 29개 테이블만 상세하다.** 뒤 단계의 영역은 6장에 자리만 잡아 두었다. 컬럼은 [02 테이블 정의서](02_테이블정의서.md)에 있다.

관련 문서: [03 코드·상태 정의서](03_코드·상태정의서.md) · [04 화면–테이블 매핑표](04_화면-테이블매핑.md) · [05 물리 설계](05_물리설계.md) · [API 명세](../API명세/01_API명세.md)

읽는 법: 선 끝의 표시가 관계의 개수다. `||`는 1개, `o|`는 0 또는 1개, `o{`는 0개 이상이다. 그림은 Mermaid 문법이며 이 파일에서 직접 고친다.

## 1. 전체 흐름

운영 조직 하나가 여러 고객사를 지원한다. 사람은 초대를 받아 계정을 만들고, 로그인한 요청자나 공개 양식·고객사 위젯의 방문자가 티켓을 접수한다. 접수한 순간 생기는 행은 아래와 같다.

| 동작 | 생기는 핵심 행 |
|---|---|
| 초대 | invitations, mail_deliveries, audit_logs |
| 초대 수락 | users, user_sessions, (팀을 지정한 초대면) team_members |
| 로그인 | user_sessions. 2단계 인증 계정은 login_challenges를 먼저 거친다 |
| 임시 첨부 | uploads |
| 접수 | tickets, ticket_participants(로그인 접수), ticket_events, submissions, attachments, audit_logs |

```mermaid
erDiagram
    organizations ||--o{ customers : "지원한다"
    organizations ||--o{ users : "소속"
    customers o|--o{ users : "고객 계정"
    organizations ||--o{ request_forms : "공개 양식"
    customers o|--o{ tickets : "고객사 범위"
    users o|--o{ tickets : "요청자"
    request_forms o|--o{ tickets : "접수 경로"
    tickets ||--o{ ticket_participants : "참여자"
    tickets ||--o{ ticket_events : "이력"
    tickets ||--o{ attachments : "첨부"
    tickets ||--|| submissions : "제출 키"
```

## 2. 계정·권한

역할은 `users.role` 하나로 정한다. 고객 역할(`customer`, `customer_admin`)만 고객사를 가진다. 담당자(`agent`)가 볼 수 있는 고객사는 `agent_customer_access`의 행이거나 `users.all_customers`로 정한다. 관리자는 조직 전체를 본다.

```mermaid
erDiagram
    organizations ||--o{ customers : ""
    organizations ||--o{ users : ""
    organizations ||--o{ teams : ""
    customers o|--o{ users : "customer_id"
    teams ||--o{ team_members : ""
    users ||--o{ team_members : ""
    users ||--o{ agent_customer_access : "담당자"
    customers ||--o{ agent_customer_access : ""
    organizations ||--o{ invitations : ""
    customers o|--o{ invitations : ""
    teams o|--o{ invitations : ""
    invitations o|--o| users : "accepted_user_id"
```

## 3. 로그인·세션

비밀번호를 통과하면 세션을 만든다. 2단계 인증을 쓰는 계정은 그 전에 `login_challenges`를 한 번 거친다. 실패 횟수는 계정 존재 여부와 상관없이 이메일 해시와 발신지 해시로 `login_throttles`에 센다. 그래서 `users`와 선으로 잇지 않는다.

```mermaid
erDiagram
    users ||--o{ user_sessions : ""
    users ||--o{ login_challenges : "2단계 확인 대기"
    users ||--o| user_two_factors : ""
    user_two_factors ||--o{ two_factor_recovery_codes : ""
    users ||--o{ password_resets : ""
    invitations o|--o{ mail_deliveries : ""
    password_resets o|--o{ mail_deliveries : ""
```

## 4. 접수

티켓 번호는 조직 안에서 1부터 이어지고 `ticket_counters`가 마지막 번호를 가진다. 같은 제출을 다시 보내면 `submissions`의 유일 제약에 걸려 기존 티켓을 돌려준다. 파일은 먼저 `uploads`에 임시로 올리고, 티켓을 저장할 때 `attachments`로 확정한다.

```mermaid
erDiagram
    organizations ||--|| ticket_counters : ""
    organizations ||--o{ service_subtypes : ""
    organizations ||--o{ request_forms : ""
    customers o|--o{ request_forms : "접수 범위"
    request_forms o|--o{ tickets : ""
    service_subtypes o|--o{ tickets : "서비스 요청만"
    customers o|--o{ tickets : ""
    users o|--o{ tickets : "requester_user_id"
    tickets ||--o{ ticket_participants : ""
    users ||--o{ ticket_participants : ""
    tickets ||--o{ ticket_events : ""
    tickets ||--|| submissions : ""
    projects ||--o| widgets : "프로젝트별 공개 키"
    request_forms ||--o{ widgets : "고객사 전용 양식"
    projects o|--o{ tickets : "현재 연결"
    widgets o|--o{ submissions : "위젯 제출"
    request_forms o|--o{ submissions : "공개 양식 제출"
    users o|--o{ submissions : "로그인 제출"
    request_forms o|--o{ uploads : "공개 업로드"
    users o|--o{ uploads : "로그인 업로드"
    uploads ||--o| attachments : "확정"
    tickets ||--o{ attachments : ""
```

`audit_logs`는 대상을 종류와 식별값으로 가리키고 외래 키를 걸지 않는다. `rate_limit_buckets`와 `login_throttles`는 해시 키만 가지므로 다른 테이블과 관계가 없다.

## 5. 연동

토큰은 계정 하나를 대신한다. 서비스 계정은 `users`의 행이므로 역할·고객사·조회 범위 규칙을 그대로 쓴다. 토큰으로 한 변경은 `audit_logs`가 토큰을 가리킨다.

```mermaid
erDiagram
    users ||--o{ api_tokens : "user_id: 대신하는 계정"
    users ||--o{ api_tokens : "created_by: 발급자"
    api_tokens o|--o{ audit_logs : "토큰 경유 기록"
    users o|--o{ tickets : "api 채널의 요청자"
```

## 6. 뒤 단계에 추가할 영역

각 단계를 시작하기 전에 이 문서 묶음(01~05, 스키마, API 명세)에 그 단계의 테이블과 API를 먼저 쓰고, 그다음에 구현한다. 아래 테이블 이름은 예정이며 그 단계의 설계에서 확정한다. 근거는 [기술 설계서](../TECH-DESIGN.md) §3·§6·§7·§10이다.

| 단계 | 영역 | 예정 테이블 | M1 테이블에 더하는 것 |
|---|---|---|---|
| M2 | C 티켓 운영 | triage_recommendations, ticket_messages, message_mentions, time_entries, priority_rules, assignment_rules, notification_settings, reply_drafts(토큰이 만든 답변 초안과 담당자 승인) | tickets에 긴급도·영향도·우선순위·담당 팀·담당자·시간 기록 컬럼. attachments에 message_id. ticket_events의 종류 확장 운영 현황 대시보드(F-26)를 위해 tickets에 배정·팀·해결 시각 컬럼과 (organization_id, status)·담당자 인덱스. 집계 전용 테이블은 두지 않는다 |
| M2 | D 프로젝트 | project_members, cycles, tasks, stage_confirmations | projects에 담당자·목표 등 업무 속성, tickets에 task_id·cycle_id |
| M3 | E GitHub 연동 | github_installations, allowed_repositories, project_repositories, transfers, issue_links, pull_request_links, webhook_deliveries, task_issue_links, issue_import_settings, github_user_links | — |
| M4 | F QA·배포 확인 | change_sets, change_set_items, qa_results, deploy_verifications, resolutions | — |
| M6 | G 이메일 | mailboxes, inbound_mails | tickets에 회신 토큰 컬럼. mail_deliveries의 종류 확장 |
| M7 | SLA | business_calendars, sla_policies, ticket_deadlines, escalations | — |
| M8 | 릴리스·배포 | github_projects, project_items, check_runs, releases, deployment_records | cycles에 운영 반영 근거 |
| M9 | 장애·지식 | monitoring_sources, alert_events, problems, problem_tickets, kb_articles, kb_article_versions | — |
| M10 | 포털·대기열 | form_field_rules, saved_views, bulk_assignments | request_forms에 유형별 필수 항목 |
| M11 | 관계·종료·승인 | ticket_relations, dispositions, resolution_offers, ola_policies, ola_spans, approval_policies, approval_requests | — |
