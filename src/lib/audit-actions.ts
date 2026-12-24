/**
 * 변경 이력의 동작 코드 이름표(SCR-23).
 *
 * 서버가 남기는 코드를 모아 사람이 읽는 말로 옮긴다. 서버에 코드 목록을 주는 API 가 없어 손으로 맞춘다.
 * 여기 없는 코드는 화면에 코드 그대로 보이고, 거르기 목록에는 나오지 않는다.
 * 새 코드를 서버에 더하면 이 표에도 더한다.
 */
export const AUDIT_ACTION_GROUPS: { label: string; actions: Record<string, string> }[] = [
  {
    label: "로그인·계정",
    actions: {
      "auth.login_succeeded": "로그인",
      "auth.logout": "로그아웃",
      "auth.login_locked": "로그인 차단",
      "auth.password_changed": "비밀번호 변경",
      "auth.password_reset_requested": "비밀번호 재설정 요청",
      "auth.password_reset_completed": "비밀번호 재설정",
      "admin.bootstrapped": "첫 관리자 생성",
      "admin.recovered": "관리자 복구",
    },
  },
  {
    label: "사용자·초대",
    actions: {
      "user.registered": "사용자 등록",
      "user.role_changed": "역할 변경",
      "user.status_changed": "계정 상태 변경",
      "user.customer_access_changed": "조회 범위 변경",
      "invitation.created": "초대",
      "invitation.resent": "초대 재발송",
      "invitation.revoked": "초대 취소",
      "invitation.accepted": "초대 수락",
    },
  },
  {
    label: "조직·고객사·팀",
    actions: {
      "organization.updated": "조직 설정 변경",
      "customer.created": "고객사 생성",
      "customer.updated": "고객사 변경",
      "customer.projects_set": "고객사 프로젝트 지정",
      "team.created": "팀 생성",
      "team.updated": "팀 변경",
      "team.members_set": "팀 구성원 지정",
      "assignment_rules.set": "기본 배정 규칙 저장",
    },
  },
  {
    label: "접수 설정",
    actions: {
      "request_config.updated": "접수 설정 변경",
      "request_form.created": "공개 양식 생성",
      "request_form.updated": "공개 양식 변경",
      "widget.configured": "위젯 설정",
      "mailbox.created": "수신 메일함 생성",
      "mailbox.updated": "수신 메일함 변경",
      "mailbox.secret_rotated": "수신 메일함 비밀값 재발급",
      "monitoring_source.created": "모니터링 연동 생성",
      "monitoring_source.updated": "모니터링 연동 변경",
      "monitoring_source.secret_rotated": "모니터링 연동 비밀값 재발급",
    },
  },
  {
    label: "정책",
    actions: {
      "business_calendar.created": "업무 달력 생성",
      "business_calendar.updated": "업무 달력 변경",
      "sla_policy.created": "SLA 정책 생성",
      "sla_policy.updated": "SLA 정책 변경",
      "ola_policies.updated": "OLA 정책 변경",
      "approval_policies.updated": "승인 정책 변경",
      "resolution_policies.updated": "해결 정책 변경",
    },
  },
  {
    label: "연동·알림",
    actions: {
      "service_account.created": "서비스 계정 생성",
      "api_token.created": "토큰 발급",
      "api_token.revoked": "토큰 폐기",
      "notification_channel.created": "알림 채널 생성",
      "notification_channel.updated": "알림 채널 변경",
      "notification_channel.archived": "알림 채널 보관",
      "notification_channel.auto_disabled": "알림 채널 자동 중지",
      "notification_channel.secret_rotated": "알림 채널 비밀값 재발급",
      "notification_channel.tested": "알림 채널 시험 발송",
      "mail.retried": "메일 다시 보내기",
    },
  },
  {
    label: "GitHub",
    actions: {
      "github.connected": "GitHub 연결",
      "github.disconnected": "GitHub 연결 끊기",
      "github.repositories_set": "사용할 저장소 저장",
      "github_account.updated": "GitHub 계정 연결 변경",
      "github.transfer_requested": "이슈 이관 요청",
      "github.transfer_retried": "이슈 이관 다시 시도",
      "github.transfer_reconciled": "이슈 이관 대조",
      "github.transfer_manual_link": "이슈 직접 연결",
      "github.transfer_existing_linked": "기존 이슈 연결",
      "github.transfer_not_created": "이슈 만들지 않음으로 확정",
      "github.transfer_unlinked": "이슈 연결 해제",
    },
  },
  {
    label: "티켓",
    actions: {
      "ticket.created": "티켓 접수",
      "ticket.updated": "티켓 변경",
      "ticket.triage_decided": "분류 결정",
      "ticket.disposition_recorded": "처리 결과 기록",
      "ticket.closed_no_response": "무응답 종료",
      "ticket.participant_added": "참여자 추가",
      "ticket.participant_removed": "참여자 빼기",
      "ticket.relation_added": "관련 티켓 연결",
      "ticket.relation_removed": "관련 티켓 연결 해제",
      "ticket.draft_created": "답변 초안 작성",
      "ticket.approval_requested": "승인 요청",
      "ticket.satisfaction_submitted": "만족도 응답",
      "ticket.change_set_ref_added": "변경 묶음 참조 추가",
      "ticket.pull_request_excluded": "PR 제외",
      "ticket.qa_recorded": "QA 결과 기록",
      "ticket.deploy_verified": "운영 반영 확인",
      "ticket.release_published": "릴리스 안내 발행",
      "time_entry.created": "투입시간 기록",
    },
  },
  {
    label: "프로젝트·작업",
    actions: {
      "project.created": "프로젝트 생성",
      "project.updated": "프로젝트 변경",
      "project.members_set": "프로젝트 구성원 지정",
      "project.github_project_set": "GitHub 프로젝트 지정",
      "project.repository_added": "저장소 추가",
      "project.repository_updated": "저장소 변경",
      "project.repository_removed": "저장소 빼기",
      "project.repository_release_branches_changed": "릴리스 브랜치 변경",
      "project_repository.issue_import_set": "이슈 가져오기 설정",
      "project_repository.owner_cleared": "저장소 담당 해제",
      "cycle.scope_confirmed": "주기 범위 확정",
      "cycle.release_set": "주기 릴리스 지정",
      "cycle.release_cleared": "주기 릴리스 해제",
      "cycle.completed": "주기 완료",
      "task.created": "작업 생성",
      "task.updated": "작업 변경",
      "task.issue_requested": "작업 이슈 요청",
      "task.agent.start": "AI 작업 시작",
      "task.agent.stop": "AI 작업 중지",
      "task_issue.retry": "작업 이슈 다시 시도",
      "task_issue.reconcile": "작업 이슈 대조",
      "task_issue.manual_link": "작업 이슈 직접 연결",
      "task_issue.not_created": "작업 이슈 만들지 않음으로 확정",
      "work_channel.created": "업무 채널 생성",
    },
  },
  {
    label: "문제·지식",
    actions: {
      "problem.created": "문제 생성",
      "problem.updated": "문제 변경",
      "knowledge_article.created": "지식 문서 생성",
      "knowledge_article.updated": "지식 문서 변경",
    },
  },
];

export const AUDIT_ACTION_NAMES: Record<string, string> = Object.assign({}, ...AUDIT_ACTION_GROUPS.map((group) => group.actions));

/** 코드의 이름. 표에 없으면 코드 그대로 돌려준다. */
export const auditActionName = (code: string) => AUDIT_ACTION_NAMES[code] ?? code;
