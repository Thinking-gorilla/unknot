import { z } from "zod";
import { fail } from "@/server/http/errors";
import { json, route } from "@/server/http/route";
import { updateTicket, updateTicketInput } from "@/server/services/ticket-ops";

const input = updateTicketInput.extend({ reviewed: z.boolean().default(true) });

export const PATCH = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: input }, async ({ app, actor, params, body, requestId }) => {
  const { reviewed, ...fields } = body;
  return json(await updateTicket(app, actor, params.ticketId, fields, requestId, async (_tx, ticket, set) => {
    if (ticket.status === "closed" || ticket.status === "resolved") throw fail("ACTION_NOT_ALLOWED");
    if (reviewed !== !!ticket.intakeReviewedAt) set.intakeReviewedAt = reviewed ? app.now() : null;
  }));
});
