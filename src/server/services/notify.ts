import { and, eq, inArray, sql } from "drizzle-orm";
import type { App } from "../app";
import { isStaff, type Actor } from "../auth/actor";
import { mailDeliveries, notifications, notificationSettings, tickets, users, type NotificationKind } from "../db/schema";
import type { Db } from "./accounts";
import { dispatchChannels } from "./channels";
import { ticketScope } from "./scope";
import { publishStaffEvent } from "./staff-events";

/** 직원이 메일을 끌 수 있는 알림(코드·상태 정의서 9.5). 나머지는 고객 안내라 끌 수 없다. */
export const STAFF_KINDS: NotificationKind[] = [
  "ticket_created",
  "ticket_assigned",
  "mentioned",
  "requester_replied",
  "reopen_requested",
  "draft_created",
  "task_assigned",
  "participant_added",
  "transfer_failed",
  "mail_held",
  "sla_warning",
  "sla_breached",
  "approval_requested",
  "approval_decided",
  "repository_assigned",
  "repository_deployment",
  "project_qa_ready",
  "deployment_confirmation_missing",
];

type TicketRef = { id: number; publicId: string; number: number; title: string; organizationId: number };

export type Notice = {
  kind: NotificationKind;
  organizationId: number;
  /** 받을 계정. 비활성이거나 그 티켓을 볼 수 없는 사람, 일으킨 사람은 빠진다. */
  userIds: number[];
  actorUserId?: number | null;
  ticket?: TicketRef;
  taskId?: number | null;
  /** 받는 사람에게 보일 값만 넣는다. 고객에게 가는 알림에는 담당자·팀 이름과 내부 메모를 넣지 않는다. */
  detail: Record<string, unknown>;
  /** 계정 없는 요청자의 회신 이메일(공개 알림만). */
  replyEmail?: string | null;
  dispatch?: boolean;
};

/** 받는 사람이 그 티켓을 볼 수 있는지. 조회 범위 규칙(scope.ts)을 그 사람 기준으로 다시 적용한다. */
export async function canSee(tx: Db, user: typeof users.$inferSelect, ticketId: number) {
  const viewer = {
    userId: user.id,
    organizationId: user.organizationId,
    role: user.role,
    customerId: user.customerId,
    allCustomers: user.allCustomers,
  } as Actor;
  const [row] = await tx.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.id, ticketId), await ticketScope(tx, viewer)));
  return !!row;
}

/** 업무 변경과 같은 트랜잭션 안에서 부른다. 화면 알림 행과 메일 발송 기록을 함께 만든다. */
export async function notify(app: App, tx: Db, notice: Notice) {
  const ids = [...new Set(notice.userIds)].filter((id) => id !== notice.actorUserId);
  const recipients = ids.length
    ? await tx
        .select()
        .from(users)
        .where(and(inArray(users.id, ids), eq(users.organizationId, notice.organizationId), eq(users.status, "active")))
    : [];
  const optedOut = STAFF_KINDS.includes(notice.kind) && recipients.length
    ? new Set(
        (
          await tx
            .select({ userId: notificationSettings.userId })
            .from(notificationSettings)
            .where(and(inArray(notificationSettings.userId, recipients.map((r) => r.id)), eq(notificationSettings.kind, notice.kind), eq(notificationSettings.email, false)))
        ).map((r) => r.userId),
      )
    : new Set<number>();
  const detail = notice.ticket ? { ...notice.detail, number: `TKT-${notice.ticket.number}`, title: notice.ticket.title } : notice.detail;
  const intakeRecipients: number[] = [];
  for (const user of recipients) {
    if (notice.ticket && !(await canSee(tx, user, notice.ticket.id))) continue;
    await tx.insert(notifications).values({
      organizationId: notice.organizationId,
      userId: user.id,
      kind: notice.kind,
      ticketId: notice.ticket?.id ?? null,
      taskId: notice.taskId ?? null,
      detail,
    });
    if (notice.detail.intakeChannel && isStaff(user.role) && !user.isServiceAccount) intakeRecipients.push(user.id);
    // 서비스 계정은 메일함이 없을 수 있어 화면 알림만 남긴다.
    if (!notice.ticket || user.isServiceAccount || optedOut.has(user.id)) continue;
    await queueTicketMail(app, tx, notice, user.email, { ...detail, audience: user.role === "admin" || user.role === "agent" ? "staff" : "customer" });
  }
  await publishStaffEvent(tx, notice.organizationId, intakeRecipients, "ticket-intake");
  if (notice.replyEmail && notice.ticket && !STAFF_KINDS.includes(notice.kind)) {
    await queueTicketMail(app, tx, notice, notice.replyEmail, { ...detail, audience: "guest" });
  }
  // 외부 알림 채널(코드·상태 정의서 20.3). 저장소 배포는 기록마다 한 번만 보내야 해서 부르는 쪽이 직접 보낸다.
  if (notice.dispatch !== false && notice.kind !== "repository_deployment") await dispatchChannels(app, tx, notice);
}

async function queueTicketMail(app: App, tx: Db, notice: Notice, toEmail: string, detail: Record<string, unknown>) {
  const [delivery] = await tx
    .insert(mailDeliveries)
    .values({
      organizationId: notice.organizationId,
      kind: "ticket_notice",
      toEmail,
      ticketId: notice.ticket!.id,
      detail: { ...detail, kind: notice.kind, ticketId: notice.ticket!.publicId },
    })
    .returning();
  await app.queue.sendMail(tx, delivery.publicId);
}

/** 팀 구성원(활성 직원). 팀이 없으면 빈 목록. */
export async function teamMemberIds(tx: Db, teamId: number | null) {
  if (!teamId) return [];
  const rows = await tx.execute<{ user_id: string }>(
    sql`select tm.user_id from team_members tm join users u on u.id = tm.user_id where tm.team_id = ${teamId} and u.status = 'active'`,
  );
  return rows.rows.map((r) => Number(r.user_id));
}

export async function adminIds(tx: Db, organizationId: number) {
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.organizationId, organizationId), eq(users.role, "admin"), eq(users.status, "active"), eq(users.isServiceAccount, false)));
  return rows.map((r) => r.id);
}

/** 담당자, 없으면 팀 구성원, 그도 없으면 관리자(코드·상태 정의서 9.5). */
export async function handlersOf(tx: Db, ticket: { organizationId: number; assigneeUserId: number | null; teamId: number | null }, fallbackToAdmins = false) {
  if (ticket.assigneeUserId) return [ticket.assigneeUserId];
  const team = await teamMemberIds(tx, ticket.teamId);
  if (team.length || !fallbackToAdmins) return team;
  return adminIds(tx, ticket.organizationId);
}

export async function participantIds(tx: Db, ticketId: number) {
  const rows = await tx.execute<{ user_id: string }>(sql`select user_id from ticket_participants where ticket_id = ${ticketId}`);
  return rows.rows.map((r) => Number(r.user_id));
}
