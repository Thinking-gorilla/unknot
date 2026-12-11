import { json, route } from "@/server/http/route";
import { limitOf, uuid } from "@/server/http/input";
import * as directory from "@/server/services/directory";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, query }) =>
  json(
    await directory.listAuditLogs(app, actor, {
      from: query.get("from"),
      to: query.get("to"),
      action: query.get("action"),
      actorId: uuid.safeParse(query.get("actorId")).data ?? null,
      targetType: query.get("targetType"),
      targetId: query.get("targetId"),
      limit: limitOf(query),
      cursor: query.get("cursor"),
    }),
  ),
);
