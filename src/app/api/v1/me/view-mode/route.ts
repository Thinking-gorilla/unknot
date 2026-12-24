import { eq } from "drizzle-orm";
import { z } from "zod";
import { homeOf, VIEW_MODES } from "@/lib/view-mode";
import { users } from "@/server/db/schema";
import { json, route } from "@/server/http/route";

/** 본인의 보기 모드(API 명세 28장). */
export const PUT = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: z.strictObject({ mode: z.enum(VIEW_MODES) }) }, async ({ app, actor, body }) => {
  await app.db.update(users).set({ viewMode: body.mode }).where(eq(users.id, actor.userId));
  return json({ mode: body.mode, home: homeOf({ role: actor.role, viewMode: body.mode }) });
});
