import { json, route } from "@/server/http/route";
import { csv, limitOf } from "@/server/http/input";
import * as tickets from "@/server/services/tickets";

export const GET = route({ access: { kind: "session", token: ["tickets:read"] } }, async ({ app, actor, query }) =>
  json(
    await tickets.listTickets(app, actor, {
      scope: query.get("scope"),
      channel: csv(query, "channel"),
      query: query.get("query"),
      status: csv(query, "status"),
      limit: limitOf(query),
      cursor: query.get("cursor"),
      sort: query.get("sort"),
      filters: {
        open: query.get("open") === "true",
        type: csv(query, "type"),
        priority: csv(query, "priority"),
        team: query.get("team"),
        assignee: query.get("assignee"),
        customer: query.get("customer"),
        project: query.get("project"),
        cycle: query.get("cycle"),
        age: query.get("age"),
        createdOn: query.get("createdOn"),
        resolvedOn: query.get("resolvedOn"),
        drafts: query.get("drafts"),
        reopenRequested: query.get("reopenRequested") === "true",
        transfer: query.get("transfer"),
        sla: query.get("sla"),
        intake: query.get("intake"),
      },
    }),
  ),
);

export const POST = route(
  { access: { kind: "session", token: ["tickets:write"] }, body: tickets.portalTicketInput },
  async ({ app, actor, body, req, requestId }) => {
    const result = await tickets.createTicket(app, actor, body, tickets.idempotencyKeyOf(req.headers), requestId);
    return json(result.ticket, result.created ? 201 : 200);
  },
);
