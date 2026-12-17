export const WORK_CHANNEL_EVENT_NAMES = {
  ticket_created: "새 요청 접수",
  sla_warning: "SLA 기한 임박",
  sla_breached: "SLA 기한 초과",
  reopen_requested: "재오픈 요청",
  approval_requested: "승인 요청",
  transfer_failed: "GitHub 이관 실패·확인 필요",
  mail_held: "수신 메일 보류",
  repository_deployment: "저장소 운영 배포·롤백",
  project_qa_ready: "개발 작업 완료 · 검증 요청",
  deployment_confirmation_missing: "운영 반영 확인 누락",
} as const;

export const WORK_CHANNEL_MODES = {
  all: "모든 새 메시지와 알림",
  mentions: "나를 멘션한 메시지",
  selected: "선택한 이벤트와 내 멘션",
  muted: "알림 끄기",
} as const;

export type WorkChannelEvent = keyof typeof WORK_CHANNEL_EVENT_NAMES;
export type WorkChannelMode = keyof typeof WORK_CHANNEL_MODES;
export type ChannelOption = { id: string; name: string };
export type WorkChannel = ChannelOption & {
  description: string;
  team: ChannelOption | null;
  project: ChannelOption | null;
  events: WorkChannelEvent[];
  subscription: { mode: WorkChannelMode; events: WorkChannelEvent[] };
  unreadCount: number;
};

export type WorkChannelMessage = {
  id: string;
  body: string;
  event: WorkChannelEvent | null;
  author: string | null;
  createdAt: string;
  pinnedAt: string | null;
  sourcePath: string | null;
  mentions: string[];
  unread: boolean;
  unreadReplies: number;
  acknowledged: boolean;
  acknowledgers: string[];
  replyCount: number;
};
