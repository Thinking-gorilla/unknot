import type { Actor } from "../auth/actor";
import { auditLogs, securityEvents, type AuditTarget, type SecurityEventKind } from "../db/schema";
import type { Db } from "./accounts";

export type AuditEntry = {
  action: string;
  targetType: AuditTarget;
  targetId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
};

export type AuditBy =
  | { actor: Actor; requestId?: string }
  | { system: true; organizationId: number | null; actorUserId?: number | null; requestId?: string };

/** 상태를 바꾼 트랜잭션 안에서 부른다. 비밀번호·토큰·비밀값을 넣지 않는다. */
export async function audit(tx: Db, by: AuditBy, entry: AuditEntry) {
  const base =
    "actor" in by
      ? {
          organizationId: by.actor.organizationId,
          actorUserId: by.actor.userId,
          via: by.actor.via,
          apiTokenId: by.actor.token?.id ?? null,
        }
      : { organizationId: by.organizationId, actorUserId: by.actorUserId ?? null, via: "system" as const, apiTokenId: null };
  await tx.insert(auditLogs).values({
    ...base,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId ?? null,
    before: entry.before ?? null,
    after: entry.after ?? null,
    reason: entry.reason ?? null,
    requestId: by.requestId ?? null,
  });
}

/** 실패한 시도와 탐지용 기록. 변경 이력과 달리 90일 뒤 지운다. */
export async function securityEvent(
  db: Db,
  event: {
    kind: SecurityEventKind;
    organizationId?: number | null;
    userId?: number | null;
    apiTokenId?: number | null;
    accountKeyHash?: string | null;
    sourceKeyHash?: string | null;
    detail?: Record<string, unknown>;
  },
) {
  await db.insert(securityEvents).values({ ...event, detail: event.detail ?? null });
}
