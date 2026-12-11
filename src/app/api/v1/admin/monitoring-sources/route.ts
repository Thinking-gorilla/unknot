import { json, route } from "@/server/http/route";
import * as monitoring from "@/server/services/monitoring";

/** 모니터링 소스(API 명세 20.2). */
export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await monitoring.listSources(app, actor)));

export const POST = route({ access: { kind: "session", roles: ["admin"], reauth: true }, body: monitoring.sourceInput }, async ({ app, actor, body, requestId }) =>
  json(await monitoring.createSource(app, actor, body, requestId), 201),
);
