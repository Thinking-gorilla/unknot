import { limitOf } from "@/server/http/input";
import { json, route } from "@/server/http/route";
import * as problems from "@/server/services/problems";

/** 문제 기록(API 명세 20.3). */
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, query }) =>
  json(
    await problems.listProblems(app, actor, {
      q: query.get("q"),
      status: query.get("status"),
      ownerId: query.get("ownerId"),
      service: query.get("service"),
      limit: limitOf(query),
      cursor: query.get("cursor"),
    }),
  ),
);

export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: problems.problemInput }, async ({ app, actor, body, requestId }) => json(await problems.createProblem(app, actor, body, requestId), 201));
