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
| 로그인 | user_sessions |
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

비밀번호를 통과하면 세션을 만든다. 실패 횟수는 계정 존재 여부와 상관없이 이메일 해시와 발신지 해시로 `login_throttles`에 센다. 그래서 `users`와 선으로 잇지 않는다.

```mermaid
erDiagram
    users ||--o{ user_sessions : ""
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

## 5a. 티켓 운영 (M2)

답변·메모는 쌓기만 한다. 담당자·팀·주기·작업은 조직·프로젝트를 포함한 복합 외래 키로 걸어 다른 조직·다른 프로젝트의 값이 들어가지 않게 한다. 우선순위는 긴급도·영향도에서 계산한 값이다(별도 규칙 테이블을 두지 않는다. 산정표는 코드·상태 정의서 9.1). 운영 현황은 집계 테이블 없이 `tickets`를 바로 센다.

```mermaid
erDiagram
    tickets ||--o{ ticket_messages : "답변·메모"
    ticket_messages ||--o{ message_mentions : "멘션"
    ticket_messages o|--o{ attachments : "message_id"
    tickets ||--o{ reply_drafts : "토큰 초안"
    reply_drafts o|--o| ticket_messages : "승인해서 생긴 답변"
    tickets ||--o{ time_entries : "투입시간"
    teams o|--o{ tickets : "(organization_id, team_id)"
    users o|--o{ tickets : "(organization_id, assignee_user_id)"
    assignment_rules }o--|| teams : "기본 배정"
    assignment_rules }o--o| projects : "프로젝트별"
    users ||--o{ notifications : "받는 사람"
    users ||--o{ notification_settings : "메일 끄기"
    users ||--o{ request_keys : "제출 키"
```

## 5b. 프로젝트 (M2)

```mermaid
erDiagram
    projects ||--o{ project_members : "구성원"
    projects ||--|{ cycles : "주기(진행 중은 하나)"
    cycles ||--o{ stage_confirmations : "QA·반영·안내 근거"
    projects ||--o{ tasks : "작업"
    cycles o|--o{ tasks : "(project_id, cycle_id)"
    cycles o|--o{ tickets : "(project_id, cycle_id)"
    tasks o|--o{ tickets : "(project_id, task_id)"
```

## 5c. GitHub 연동 (M3)

조직마다 활성 설치는 하나다. 저장소 사본의 `allowed`가 관리자의 사용 허용, `accessible`이 GitHub의 현재 접근이다. 티켓·저장소마다 진행 중이거나 연결된 이관은 하나(부분 유일 색인)이고, 미생성 확정·연결 해제 뒤 새 이관을 만든다. 웹훅은 전달 ID로 한 번만 처리한다.

```mermaid
erDiagram
    organizations ||--o{ github_installations : "설치(활성 하나)"
    github_installations ||--o{ github_repositories : "접근 가능 저장소"
    github_repositories o|--o{ projects : "repository_id"
    tickets ||--o{ transfer_previews : "확인한 전송본"
    tickets ||--o{ github_transfers : "이관"
    github_repositories ||--o{ github_transfers : "대상 저장소"
    github_transfers ||--o{ pull_request_links : "연결 PR"
    users ||--o{ github_setup_states : "설치 state"
```

## 5d. QA·운영 반영 확인 (M4)

변경 집합은 저장하지 않고 계산한다(연결된 이관의 제외하지 않은 병합 PR + 참조). 집합이 바뀌면 `tickets.change_set_version`이 오르고, QA 결과는 그때의 버전과 사본을 가진다. 운영 반영 확인은 QA 결과 하나를 가리킨다.

```mermaid
erDiagram
    tickets ||--o{ change_set_refs : "커밋·릴리스 참조"
    github_transfers ||--o{ pull_request_links : "병합 PR(제외 표시)"
    tickets ||--o{ qa_results : "QA(버전·사본)"
    qa_results ||--o{ deploy_verifications : "운영 반영 확인"
```

## 5e. AI 분류 추천 (M5)

추천 실행은 쌓기만 하고 티켓을 바꾸지 않는다. 담당자의 수락·수정만 티켓의 유형·팀을 바꾸며 결정 기록과 같은 트랜잭션이다.

```mermaid
erDiagram
    tickets ||--o{ triage_runs : "추천 실행"
    teams |o--o{ triage_runs : "추천 팀"
    tickets ||--o{ triage_decisions : "분류 결정"
    triage_runs |o--o{ triage_decisions : "참조한 추천"
```

## 5f. 이메일 접수·회신 (M6)

수신 메일은 (메일함, Message-ID)로 한 번만 저장한다. 답장은 받는 주소의 회신 토큰 해시로 티켓을 찾는다.

```mermaid
erDiagram
    organizations ||--o{ mailboxes : "지원 주소"
    customers |o--o{ mailboxes : "접수 고객사"
    mailboxes ||--o{ inbound_mails : "수신 기록"
    tickets |o--o{ inbound_mails : "만든·연결한 티켓"
    ticket_messages |o--o| inbound_mails : "붙인 답변"
```

## 5g. SLA (M7)

```mermaid
erDiagram
    organizations ||--o{ business_calendars : "영업 캘린더"
    business_calendars ||--o{ calendar_holidays : "휴일"
    business_calendars ||--o{ sla_policies : "계산 기준"
    customers |o--o{ sla_policies : "고객사 정책"
    sla_policies ||--o{ ticket_deadlines : "붙은 기한"
    tickets ||--o{ ticket_deadlines : "응답·해결 기한"
```

## 5h. GitHub Projects·CI·배포, 작업 이슈 (M8)

```mermaid
erDiagram
    github_transfers ||--o{ project_items : "Project 등록"
    github_repositories ||--o{ check_runs : "CI 검사"
    github_repositories ||--o{ deployment_records : "릴리스·배포·승인·롤백"
    deployment_records ||--o{ deployment_ticket_links : "포함된 티켓"
    tickets ||--o{ deployment_ticket_links : ""
    deployment_records |o--o{ cycles : "운영 반영 근거"
    deployment_records |o--o{ deploy_verifications : "배포 근거 확인"
    tasks ||--o{ task_issue_links : "GitHub 이슈"
    github_repositories ||--o{ task_issue_links : ""
    users ||--o| github_accounts : "GitHub 계정"
    users ||--o| jira_accounts : "본인의 Jira 계정"
```

## 5i. 운영 장애·문제·지식 문서 (M9)

```mermaid
erDiagram
    monitoring_sources ||--o{ monitoring_events : "수신"
    monitoring_sources ||--o{ monitoring_alerts : "경보 묶음"
    monitoring_alerts ||--|| tickets : "장애 티켓"
    monitoring_alerts |o--o{ monitoring_events : ""
    problems ||--o{ problem_tickets : ""
    tickets ||--o{ problem_tickets : ""
    problems ||--o{ problem_tasks : "재발 방지 작업"
    tasks ||--o{ problem_tasks : ""
    knowledge_articles ||--o{ knowledge_links : ""
    tickets ||--o{ knowledge_links : ""
```

## 5j. 포털 양식 설정·저장 보기 (M10)

```mermaid
erDiagram
    organizations ||--o{ request_type_settings : "유형별 양식"
    organizations ||--o{ assignment_rules : "유형별 기본 팀"
    users ||--o{ ticket_views : "개인 보기"
    teams |o--o{ ticket_views : "팀 보기"
```

## 5k. 관계·처분·해결 확인·OLA·승인 (M11)

```mermaid
erDiagram
    tickets ||--o{ ticket_relations : "관계(중복은 대표 하나)"
    tickets ||--o{ ticket_dispositions : "배포 없는 처분"
    approval_requests |o--o{ ticket_dispositions : "승인 거절 근거"
    organizations ||--o{ resolution_policies : "무응답 종료(고객사별)"
    teams ||--o| ola_policies : "팀 OLA"
    tickets ||--o{ ola_spans : "팀 구간"
    service_subtypes ||--o| approval_policies : "승인 정책"
    tickets ||--o{ approval_requests : "승인 요청·판단"
```

## 5l. 프로젝트 다중 저장소 (v0.26)

M3의 `projects.repository_id`(프로젝트당 저장소 하나)와 M8의 `cycles.release_record_id`(주기당 근거 하나)를 대신한다. 이관·작업 이슈·배포 기록은 원래 저장소 기준이라 그대로다. 한 티켓이 저장소마다 이관을 가지고, 변경 집합 참조와 운영 반영 확인이 저장소를 가리킨다.

```mermaid
erDiagram
    projects ||--o{ project_repositories : "저장소 여러 개(기본 하나)"
    github_repositories ||--o{ project_repositories : "여러 프로젝트가 같이 씀"
    project_repositories ||--o{ project_repository_owners : "저장소 담당자 여러 명"
    users ||--o{ project_repository_owners : ""
    tickets ||--o{ github_transfers : "저장소마다 이관 하나"
    github_repositories ||--o{ change_set_refs : "참조의 저장소"
    github_repositories ||--o{ deploy_verifications : "저장소별 운영 반영 확인"
    cycles ||--o{ cycle_releases : "저장소별 운영 반영 근거"
    github_repositories ||--o{ cycle_releases : ""
    deployment_records ||--o{ cycle_releases : "근거 배포(같은 저장소)"
```

## 5m. 답변 템플릿과 외부 알림 채널 (v0.27)

리포트는 새 테이블이 없다. 답변 템플릿은 조직 공용이거나 한 사람의 것이다. 외부 알림 채널은 조직이 등록하고, 알림을 만들 때 채널마다 발송 기록이 하나씩 생긴다.

```mermaid
erDiagram
    organizations ||--o{ reply_templates : "공용·개인 답변 템플릿"
    users ||--o{ reply_templates : "개인 템플릿의 주인"
    organizations ||--o{ notification_channels : "외부 알림 채널"
    teams ||--o{ notification_channels : "팀으로 거르기(선택)"
    projects ||--o{ notification_channels : "프로젝트로 거르기(선택)"
    notification_channels ||--o{ channel_deliveries : "발송 기록"
    tickets ||--o{ channel_deliveries : "티켓 알림"
```

## 6. 뒤 단계에 추가할 영역

각 단계를 시작하기 전에 이 문서 묶음(01~05, 스키마, API 명세)에 그 단계의 테이블과 API를 먼저 쓰고, 그다음에 구현한다. 아래 테이블 이름은 예정이며 그 단계의 설계에서 확정한다. 근거는 [기술 설계서](../TECH-DESIGN.md) §3·§6·§7·§10이다.

| 단계 | 영역 | 예정 테이블 | M1 테이블에 더하는 것 |
|---|---|---|---|
| M2 ✅ | C 티켓 운영(테이블 정의서 9장에서 확정. AI 분류 추천은 M5(12장), 우선순위 규칙 테이블은 두지 않고 산정표로) | ticket_messages, message_mentions, time_entries, priority_rules, assignment_rules, notification_settings, reply_drafts(토큰이 만든 답변 초안과 담당자 승인) | tickets에 긴급도·영향도·우선순위·담당 팀·담당자·시간 기록 컬럼. attachments에 message_id. ticket_events의 종류 확장 운영 현황 대시보드(F-26)를 위해 tickets에 배정·팀·해결 시각 컬럼과 (organization_id, status)·담당자 인덱스. 집계 전용 테이블은 두지 않는다 |
| M2 ✅ | D 프로젝트 | project_members, cycles, tasks, stage_confirmations | projects에 담당자·목표 등 업무 속성, tickets에 task_id·cycle_id |
| M3 ✅ | E GitHub 연동(테이블 정의서 10장에서 확정. 허용 목록은 `github_repositories.allowed`, 프로젝트 저장소는 `projects.repository_id`, 이슈 연결은 `github_transfers`에 합쳤다. 작업 이슈 가져오기 `task_issue_links`·`issue_import_settings`·`github_user_links`는 F-23과 함께 M8) | github_installations, github_setup_states, github_repositories, transfer_previews, github_transfers, pull_request_links, webhook_deliveries | projects에 repository_id |
| M4 ✅ | E QA·운영 반영(테이블 정의서 11장에서 확정) | change_set_refs, qa_results, deploy_verifications | tickets에 change_set_version·released_version, pull_request_links에 병합 커밋·제외 |
| M5 ✅ | C AI 분류 추천(테이블 정의서 12장에서 확정. `triage_recommendations`를 실행·결정 두 테이블로 나눴다). 운영 점검은 새 테이블 없이 기존 테이블을 읽는다 | triage_runs, triage_decisions | — |
| M6 ✅ | G 이메일(테이블 정의서 13장에서 확정) | mailboxes, inbound_mails | tickets에 reply_token_hash. ticket_messages.via에 email, 알림 종류에 mail_held·ticket_received |
| M7 ✅ | SLA(테이블 정의서 14장에서 확정) | business_calendars, calendar_holidays, sla_policies, ticket_deadlines | 에스컬레이션은 별도 테이블 없이 ticket_deadlines.warned_at·breached_at과 알림·이력으로 남긴다 |
| M8 ✅ | 릴리스·배포·작업 이슈(테이블 정의서 15장에서 확정) | project_items, check_runs, deployment_records(릴리스 포함), deployment_ticket_links, github_accounts, task_issue_links | projects에 GitHub Project·가져오기 범위, cycles에 운영 반영 근거, deploy_verifications에 배포 근거 |
| M9 ✅ | 장애·지식(테이블 정의서 16장에서 확정) | monitoring_sources, monitoring_events, monitoring_alerts, problems, problem_tickets, problem_tasks, knowledge_articles, knowledge_links | tickets.channel에 `monitoring`. 문서 버전 테이블은 두지 않고 상태·버전 번호와 변경 이력으로 대신한다 |
| M10 ✅ | 포털·대기열(테이블 정의서 17장에서 확정) | request_type_settings, ticket_views | organizations에 request_config_version. 유형별 기본 팀은 assignment_rules를 쓴다. 일괄 배정은 저장 테이블 없이 티켓 이력에 남긴다 |
| M11 ✅ | 관계·종료·승인(테이블 정의서 18장에서 확정. 해결 제안은 별도 테이블 없이 해결 상태와 `resolved_at`으로 보고, 무응답 종료 정책은 `resolution_policies`에 둔다) | ticket_relations, ticket_dispositions, resolution_policies, ola_policies, ola_spans, approval_policies, approval_requests | — (ticket_events·알림 종류 확장) |
| v0.26 | 프로젝트 다중 저장소(테이블 정의서 19장에서 확정) | project_repositories, project_repository_owners, cycle_releases | change_set_refs·deploy_verifications에 repository_id. projects의 저장소·가져오기 컬럼과 cycles의 근거 컬럼은 옮긴 뒤 다음 배포에서 지운다. github_repositories·deployment_records에 복합 유일 제약 |
| v0.27 | 서비스 리포트·답변 템플릿·외부 알림 채널(테이블 정의서 20장에서 확정). 리포트는 새 테이블 없이 기존 테이블을 읽는다 | reply_templates, notification_channels, channel_deliveries | tickets에 리포트용 인덱스 둘. audit_logs.target_type에 reply_template·notification_channel |
