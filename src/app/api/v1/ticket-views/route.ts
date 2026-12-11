import { json, route } from "@/server/http/route";
import * as views from "@/server/services/ticket-views";

/** 저장 보기(API 명세 21.3). */
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor }) => json(await views.listViews(app, actor)));

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: views.viewInput }, async ({ app, actor, body }) => json(await views.createView(app, actor, body), 201));
