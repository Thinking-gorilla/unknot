import { z } from "zod";
import { json, route } from "@/server/http/route";
import { text } from "@/server/http/input";
import * as directory from "@/server/services/directory";

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, query }) =>
  json(await directory.listProjects(app, actor, { query: query.get("query"), isActive: query.get("isActive") })),
);
export const POST = route({ access: { kind: "session", roles: ["admin"] }, body: z.strictObject({ name: text(100) }) }, async ({ app, actor, body, requestId }) =>
  json(await directory.createProject(app, actor, body, requestId), 201),
);
