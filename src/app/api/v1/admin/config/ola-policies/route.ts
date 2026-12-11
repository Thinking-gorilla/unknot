import { json, route } from "@/server/http/route";
import { listOlaPolicies, olaPoliciesInput, putOlaPolicies } from "@/server/services/ola";

/** 팀별 OLA 정책(API 명세 22.4). */
export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await listOlaPolicies(app, actor)));

export const PUT = route({ access: { kind: "session", roles: ["admin"] }, body: olaPoliciesInput }, async ({ app, actor, body, requestId }) =>
  json(await putOlaPolicies(app, actor, body, requestId)),
);
