import { z } from "zod";
import { uuid } from "@/server/http/input";
import { json, route } from "@/server/http/route";
import { getCustomerProjects, setCustomerProjects } from "@/server/services/customer-projects";

const id = (value: unknown) => uuid.safeParse(value).data ?? "00000000-0000-0000-0000-000000000000";
const input = z.strictObject({ projectIds: z.array(uuid).max(500), expectedProjectIds: z.array(uuid).max(500) });

export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor, params }) =>
  json(await getCustomerProjects(app, actor, id(params.customerId))),
);

export const PUT = route({ access: { kind: "session", roles: ["admin"] }, body: input }, async ({ app, actor, params, body, requestId }) =>
  json(await setCustomerProjects(app, actor, id(params.customerId), body.projectIds, body.expectedProjectIds, requestId)),
);
