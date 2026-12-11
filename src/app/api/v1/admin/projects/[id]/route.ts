import { z } from "zod";
import { json, route } from "@/server/http/route";
import { text, uuid } from "@/server/http/input";
import * as directory from "@/server/services/directory";

const input = z.strictObject({ name: text(100).optional(), isActive: z.boolean().optional() });
export const PATCH = route({ access: { kind: "session", roles: ["admin"] }, body: input }, async ({ app, actor, params, body, requestId }) =>
  json(await directory.updateProject(app, actor, uuid.safeParse(params.id).data ?? "00000000-0000-0000-0000-000000000000", body, requestId)),
);
