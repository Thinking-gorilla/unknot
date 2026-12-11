import { json, route } from "@/server/http/route";
import { approvalPoliciesInput, listApprovalPolicies, putApprovalPolicies } from "@/server/services/approvals";

/** 세부 유형별 승인 정책(API 명세 22.5). */
export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await listApprovalPolicies(app, actor)));

export const PUT = route({ access: { kind: "session", roles: ["admin"] }, body: approvalPoliciesInput }, async ({ app, actor, body, requestId }) =>
  json(await putApprovalPolicies(app, actor, body, requestId)),
);
