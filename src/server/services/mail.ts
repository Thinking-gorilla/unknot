import { and, desc, eq, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  authVerifications,
  customers,
  invitations,
  loginThrottles,
  mailDeliveries,
  notifications,
  organizations,
  passwordResets,
  rateLimitBuckets,
  requestKeys,
  securityEvents,
  uploads,
  userSessions,
  workerHeartbeats,
} from "../db/schema";
import { logError } from "../http/errors";
import { MAIL_RETRY } from "../integrations/queue";
import type { Storage } from "../integrations/storage";
import { derivedToken } from "../security/keys";
import { replyTokenOf } from "./reply-token";

export type MailMessage = { to: string; subject: string; text: string; replyTo?: string; messageId?: string };
export type MailDeps = { db: Database; secret: string; appUrl: string; replyDomain?: string | null; send(message: MailMessage): Promise<void>; now?: () => Date };

const ROLE_NAMES = { admin: "관리자", agent: "담당자", member: "직원 요청자", customer_admin: "고객사 관리자", customer: "고객" } as const;
const when = (date: Date) => `${date.toISOString().slice(0, 16).replace("T", " ")} (UTC)`;

/**
 * 보낼 메일을 대상 행에서 다시 만든다. 본문과 토큰은 저장하지 않는다.
 * 대상이 이미 쓰였거나 취소·만료됐으면 null(보낼 필요 없음).
 * 링크의 토큰은 "#" 뒤에 둔다. 서버 로그와 Referer 에 남지 않는다.
 */
export async function renderMail(deps: MailDeps, delivery: typeof mailDeliveries.$inferSelect): Promise<MailMessage | null> {
  const now = (deps.now ?? (() => new Date()))();
  const [org] = await deps.db.select().from(organizations).where(eq(organizations.id, delivery.organizationId));
  if (delivery.kind === "invitation") {
    const [row] = await deps.db.select().from(invitations).where(eq(invitations.id, delivery.invitationId!));
    if (!row || row.acceptedAt || row.revokedAt || row.expiresAt <= now) return null;
    const [customer] = row.customerId ? await deps.db.select().from(customers).where(eq(customers.id, row.customerId)) : [];
    const link = `${deps.appUrl}/invite#token=${derivedToken(deps.secret, "invitation", row.tokenNonce)}`;
    return {
      to: delivery.toEmail,
      subject: `[unknot] ${org.name}에서 초대했습니다`,
      text: [
        `${org.name}의 unknot에 ${ROLE_NAMES[row.role]}${customer ? `(${customer.name})` : ""}(으)로 초대받았습니다.`,
        "",
        "아래 링크에서 이름과 비밀번호를 정하면 계정이 만들어집니다.",
        link,
        "",
        `이 링크는 한 번만 쓸 수 있고 ${when(row.expiresAt)}까지 유효합니다.`,
        "초대를 요청한 적이 없다면 이 메일을 무시하세요.",
      ].join("\n"),
    };
  }
  if (delivery.kind === "password_reset") {
    const [row] = await deps.db.select().from(passwordResets).where(eq(passwordResets.id, delivery.passwordResetId!));
    if (!row || row.usedAt || row.revokedAt || row.expiresAt <= now) return null;
    const link = `${deps.appUrl}/reset#token=${derivedToken(deps.secret, "password_reset", row.tokenNonce)}`;
    return {
      to: delivery.toEmail,
      subject: "[unknot] 비밀번호 재설정",
      text: [
        "비밀번호 재설정을 요청받았습니다. 아래 링크에서 새 비밀번호를 정하세요.",
        link,
        "",
        `이 링크는 한 번만 쓸 수 있고 ${when(row.expiresAt)}까지 유효합니다.`,
        "재설정하면 모든 기기에서 로그아웃됩니다. 요청한 적이 없다면 이 메일을 무시하세요.",
      ].join("\n"),
    };
  }
  if (delivery.kind === "ticket_notice") return renderTicketNotice(deps, org.name, delivery);
  const detail = delivery.detail ?? {};
  return {
    to: delivery.toEmail,
    subject: `[unknot] 관리자 계정 알림: ${String(detail.title ?? "확인이 필요합니다")}`,
    text: [String(detail.message ?? ""), "", "본인이 한 일이 아니라면 다른 관리자와 바로 확인하세요."].join("\n"),
  };
}

/** 발송 시도가 이만큼 끝나지 않으면 멈춘 것으로 보고 다른 작업이 이어받는다. 큐의 작업 만료(15분)보다 길게 둔다. */
export const MAIL_CLAIM_MS = 20 * 60_000;

/** 같은 발송을 다른 작업이 보내는 중이다. 던져서 큐가 나중에 다시 시도하게 한다(그때는 보냈거나, 멈춘 시도의 기한이 지났다). */
export class MailBusyError extends Error {
  constructor() {
    super("같은 메일을 다른 작업이 보내는 중입니다.");
    this.name = "MailBusyError";
  }
}

/**
 * 메일 작업 한 건. 성공하면 sent, 실패하면 시도 횟수와 오류를 남기고 다시 던져 큐가 재시도하게 한다.
 * 마지막 시도까지 실패하면 failed 로 둔다. 이미 보낸 기록은 다시 보내지 않는다.
 * 보내기 전에 발송 기록을 잡는다(claimed_at). 잡힌 동안 같은 발송을 다른 작업이 집으면 보내지 않고 물러난다.
 * 보낸 직후 워커가 멈춰 다시 보내게 되더라도 Message-ID 가 같아 받는 쪽에서 같은 메일로 묶인다.
 */
export async function deliverMail(deps: MailDeps, deliveryPublicId: string, retryCount = 0) {
  const now = deps.now ?? (() => new Date());
  const [delivery] = await deps.db.select().from(mailDeliveries).where(eq(mailDeliveries.publicId, deliveryPublicId));
  if (!delivery || delivery.status === "sent") return "skipped" as const;
  const message = await renderMail(deps, delivery);
  if (!message) {
    await deps.db.update(mailDeliveries).set({ status: "failed", lastError: "대상이 더 이상 유효하지 않습니다." }).where(and(eq(mailDeliveries.id, delivery.id), ne(mailDeliveries.status, "sent")));
    return "skipped" as const;
  }
  // 이번 시도를 잡는다. 조건과 갱신이 한 문장이라 동시에 온 두 작업 가운데 하나만 잡는다.
  const at = now();
  const [claimed] = await deps.db
    .update(mailDeliveries)
    .set({ attempts: sql`${mailDeliveries.attempts} + 1`, claimedAt: at })
    .where(
      and(
        eq(mailDeliveries.id, delivery.id),
        ne(mailDeliveries.status, "sent"),
        or(isNull(mailDeliveries.claimedAt), lt(mailDeliveries.claimedAt, new Date(at.getTime() - MAIL_CLAIM_MS))),
      ),
    )
    .returning({ id: mailDeliveries.id });
  if (!claimed) {
    const [current] = await deps.db.select({ status: mailDeliveries.status }).from(mailDeliveries).where(eq(mailDeliveries.id, delivery.id));
    if (current?.status === "sent") return "skipped" as const;
    throw new MailBusyError();
  }
  try {
    await deps.send({ ...message, messageId: messageIdOf(deps.appUrl, delivery.publicId) });
  } catch (error) {
    // 오류 문구에 수신 주소나 링크가 섞이지 않게 종류만 남긴다.
    const reason = (error instanceof Error ? `${error.name}: ${error.message}` : "발송 실패").replace(/https?:\/\/\S+/g, "[주소]").slice(0, 500);
    await deps.db
      .update(mailDeliveries)
      .set({ lastError: reason, status: retryCount >= MAIL_RETRY.retryLimit ? "failed" : "queued", claimedAt: null })
      .where(eq(mailDeliveries.id, delivery.id));
    throw error;
  }
  await deps.db
    .update(mailDeliveries)
    .set({ status: "sent", sentAt: now(), lastError: null, claimedAt: null })
    .where(eq(mailDeliveries.id, delivery.id));
  return "sent" as const;
}

/** 발송 기록마다 고정된 Message-ID. 같은 발송을 다시 보내도 값이 같다. */
export function messageIdOf(appUrl: string, deliveryPublicId: string) {
  let host = "unknot.local";
  try {
    host = new URL(appUrl).hostname || host;
  } catch {
    // 주소 형식이 아니면 기본 이름을 쓴다.
  }
  return `<${deliveryPublicId}@${host}>`;
}

/** 기한이 지난 임시 업로드를 지운다. 저장소가 없으면 표시만 바꾼다. */
export async function cleanupUploads(db: Database, storage: Storage | null, now = new Date()) {
  const rows = await db
    .select()
    .from(uploads)
    .where(and(eq(uploads.status, "pending"), lt(uploads.expiresAt, now)))
    // 지우지 못한 옛 파일이 쌓여도 새로 끝난 것이 밀리지 않게, 최근에 끝난 것부터 본다.
    .orderBy(desc(uploads.expiresAt))
    .limit(500);
  let cleaned = 0;
  for (const row of rows) {
    try {
      if (storage) await storage.remove(row.storageKey);
    } catch (error) {
      // 파일이 남았으니 표시도 그대로 두고 다음 정리 때 다시 지운다.
      logError(`[cleanup] 업로드 ${row.publicId}`, error);
      continue;
    }
    await db.update(uploads).set({ status: "expired" }).where(and(eq(uploads.id, row.id), eq(uploads.status, "pending")));
    cleaned += 1;
  }
  return cleaned;
}

/** 수명이 끝난 집계와 기록을 지운다(코드·상태 정의서 2.2, 5장, API 명세 12장). */
export async function cleanupExpired(db: Database, now = new Date()) {
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const DAY = 24 * 3600_000;
  await db.delete(loginThrottles).where(and(lt(loginThrottles.lastFailedAt, ago(DAY)), sql`(${loginThrottles.lockedUntil} is null or ${loginThrottles.lockedUntil} < ${now})`));
  await db.delete(rateLimitBuckets).where(lt(rateLimitBuckets.windowStart, ago(DAY)));
  await db.delete(securityEvents).where(lt(securityEvents.occurredAt, ago(90 * DAY)));
  await db.delete(userSessions).where(lt(userSessions.expiresAt, now));
  await db.delete(authVerifications).where(lt(authVerifications.expiresAt, now));
}

/** 보존 기간(일). 물리 설계 5.2 와 같은 값이다. */
export const RETENTION_DAYS = { requestKeys: 30, workerHeartbeats: 7, mailDeliveries: 180, readNotifications: 180 } as const;
/** 큐의 재시도가 모두 끝나고도 대기로 남은 발송을 실패로 닫는 기준. */
export const MAIL_STUCK_MS = 24 * 3600_000;

/**
 * 쌓이기만 하던 기록을 보존 기간에 맞춰 지운다(물리 설계 5.2). 워커의 하루 한 번 정리 작업이 부른다.
 * 재전송 판정 키, 멈춘 워커의 생존 신호, 끝난 메일 발송 기록, 읽은 알림이 대상이다. 읽지 않은 알림은 지우지 않는다.
 */
export async function cleanupRetention(db: Database, now = new Date()) {
  const ago = (days: number) => new Date(now.getTime() - days * 24 * 3600_000);
  await db.delete(requestKeys).where(lt(requestKeys.createdAt, ago(RETENTION_DAYS.requestKeys)));
  await db.delete(workerHeartbeats).where(lt(workerHeartbeats.lastSeenAt, ago(RETENTION_DAYS.workerHeartbeats)));
  // 마지막 시도에서 워커가 멈추면 대기로 남는다. 큐에는 더 시도할 작업이 없으므로 실패로 닫아 화면에 드러낸다.
  await db
    .update(mailDeliveries)
    .set({ status: "failed", claimedAt: null, lastError: sql`coalesce(${mailDeliveries.lastError}, '발송 작업이 끝나지 않았습니다.')` })
    .where(and(eq(mailDeliveries.status, "queued"), lt(mailDeliveries.createdAt, new Date(now.getTime() - MAIL_STUCK_MS))));
  await db.delete(mailDeliveries).where(and(ne(mailDeliveries.status, "queued"), lt(mailDeliveries.createdAt, ago(RETENTION_DAYS.mailDeliveries))));
  await db.delete(notifications).where(and(isNotNull(notifications.readAt), lt(notifications.createdAt, ago(RETENTION_DAYS.readNotifications))));
}

const NOTICE_TEXT: Record<string, (d: Record<string, unknown>) => [string, string]> = {
  deployment_confirmation_missing: () => ["운영 반영 확인이 필요합니다", "검증 통과 후 24시간이 지났습니다. 운영 반영 확인을 남겨 주세요."],
  project_qa_ready: () => ["검증할 개발 작업이 있습니다", "연결된 작업이 완료되었습니다. 티켓에서 검증을 진행해 주세요."],
  sla_warning: (d) => d.automation
    ? ["담당자 배정이 필요합니다", "SLA 기한이 임박한 티켓에 담당자를 배정해 주세요."]
    : ["처리 기한이 다가옵니다", `${d.deadline === "response" ? "첫 응답" : "해결"} 기한이 곧 지납니다.`],
  sla_breached: (d) => ["처리 기한이 지났습니다", `${d.deadline === "response" ? "첫 응답" : "해결"} 기한을 넘겼습니다.`],
  ticket_created: () => ["새 요청이 접수됐습니다", "배정되지 않은 새 요청입니다."],
  approval_requested: () => ["승인을 기다리는 요청이 있습니다", "지정 승인자로 정해진 서비스 요청입니다. 요청 요약을 보고 승인하거나 사유를 남겨 거절해 주세요."],
  approval_decided: (d) => [d.decision === "approved" ? "요청이 승인됐습니다" : "요청이 거절됐습니다", d.decision === "approved" ? "사전 승인이 끝나 처리를 시작할 수 있습니다." : "사전 승인이 거절됐습니다. 보완해 다시 요청하거나 종료해 주세요."],
  ticket_assigned: () => ["요청이 배정됐습니다", "요청의 담당자로 정해졌습니다."],
  mentioned: (d) => ["메모에서 언급됐습니다", `${String(d.by ?? "동료")}님이 언급했습니다.`],
  requester_replied: (d) => [d.reopened ? "요청자가 다시 열었습니다" : "요청자가 답했습니다", d.reopened ? "요청자가 해결되지 않았다고 다시 열었습니다." : "요청자가 답을 남겼습니다."],
  reopen_requested: () => ["종료된 요청에 재오픈 요청이 왔습니다", "종료된 요청에 요청자가 답했습니다. 다시 열지 정해 주세요."],
  draft_created: () => ["답변 초안이 승인을 기다립니다", "토큰으로 만든 공개 답변 초안이 있습니다."],
  participant_added: () => ["요청에 참여자로 추가됐습니다", "이제 이 요청의 답변을 함께 받습니다."],
  public_reply: () => ["요청에 답변이 왔습니다", "지원팀이 답변을 남겼습니다."],
  resolved: (d) => [
    "요청이 해결됐습니다",
    `지원팀이 요청을 해결했습니다.${d.releasedVersion ? ` 반영 버전: ${String(d.releasedVersion)}.` : ""} 해결되지 않았다면 다시 열 수 있습니다.`,
  ],
  waiting_reminder: () => ["답변을 기다리고 있습니다", "지원팀이 답변을 기다리고 있습니다. 답이 없으면 요청이 종료될 수 있습니다."],
  transfer_failed: (d) => [d.status === "needs_review" ? "GitHub 이관 결과를 확인해야 합니다" : "GitHub 이관이 실패했습니다", d.status === "needs_review" ? "이슈가 만들어졌는지 확인되지 않았습니다. 기존 이슈 대조를 해 주세요." : "이슈를 만들지 못했습니다. 원인을 조치한 뒤 다시 시도해 주세요."],
  closed_no_response: () => ["답변이 없어 요청을 종료했습니다", "답변이 없어 요청을 종료했습니다. 정해진 기간 안에 답하면 다시 열기를 요청할 수 있습니다."],
  ticket_received: () => ["요청을 접수했습니다", "요청을 접수했습니다. 이 메일에 답장하면 같은 요청에 덧붙습니다."],
  mail_held: (d) => ["확인이 필요한 수신 메일이 있습니다", `받은 메일을 자동으로 처리하지 못해 보류했습니다(${String(d.reason ?? "")}). 수신 기록에서 확인해 주세요.`],
};

/**
 * 티켓 알림 메일(코드·상태 정의서 9.5). 고객에게 가는 메일에는 담당자·팀 이름과 내부 메모를 넣지 않는다.
 * 발송 기록의 detail 에는 알림을 만들 때 받는 사람에게 보일 값만 담겨 있다.
 */
function renderTicketNotice(deps: MailDeps, orgName: string, delivery: typeof mailDeliveries.$inferSelect): MailMessage {
  const d = delivery.detail ?? {};
  const [title, lead] = (NOTICE_TEXT[String(d.kind)] ?? (() => ["요청 알림", "요청에 변경이 있습니다."]))(d);
  const audience = String(d.audience ?? "customer");
  const path = audience === "staff" ? `/ops/tickets/${String(d.ticketId)}` : `/portal/tickets/${String(d.ticketId)}`;
  const lines = [`${String(d.number ?? "")} ${String(d.title ?? "")}`.trim(), "", lead];
  if (typeof d.excerpt === "string" && d.excerpt) lines.push("", "────────", d.excerpt, "────────");
  if (audience === "guest") lines.push("", `요청 번호 ${String(d.number ?? "")}로 문의해 주세요.`);
  else lines.push("", "자세히 보기:", `${deps.appUrl}${path}`);
  lines.push("", `${orgName} · unknot`);
  // 고객·계정 없는 요청자에게는 답장이 같은 티켓에 붙도록 회신 주소에 티켓 토큰을 넣는다(코드·상태 정의서 13.5).
  const replyTo = audience !== "staff" && deps.replyDomain && d.ticketId ? `reply+${replyTokenOf(deps.secret, String(d.ticketId))}@${deps.replyDomain}` : undefined;
  return { to: delivery.toEmail, subject: `[unknot] ${String(d.number ?? "")} ${title}`, text: lines.join("\n"), ...(replyTo ? { replyTo } : {}) };
}
