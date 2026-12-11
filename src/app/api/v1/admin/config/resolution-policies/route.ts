import { json, route } from "@/server/http/route";
import { listResolutionPolicies, putResolutionPolicies, resolutionPoliciesInput } from "@/server/services/ticket-ops";

/** 해결 무응답 종료 정책(API 명세 22.3). */
export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await listResolutionPolicies(app, actor)));

export const PUT = route({ access: { kind: "session", roles: ["admin"] }, body: resolutionPoliciesInput }, async ({ app, actor, body, requestId }) =>
  json(await putResolutionPolicies(app, actor, body, requestId)),
);
