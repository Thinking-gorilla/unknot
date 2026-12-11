import { json, route } from "@/server/http/route";
import * as relations from "@/server/services/relations";

/** 관련·중복 관계(API 명세 22.1). 두 티켓을 모두 볼 수 있는 직원만. */
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params }) => json(await relations.listRelations(app, actor, params.ticketId)));

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: relations.relationInput }, async ({ app, actor, params, body, requestId }) =>
  json(await relations.addRelation(app, actor, params.ticketId, body, requestId), 201),
);
