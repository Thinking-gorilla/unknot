import { eq } from "drizzle-orm";
import { tickets } from "@/server/db/schema";
import { fail } from "@/server/http/errors";
import { uuid } from "@/server/http/input";
import { json, route } from "@/server/http/route";
import { ticketSla } from "@/server/services/sla";
import { findVisible } from "@/server/services/tickets";

/** 티켓 기한(API 명세 18.2). */
export const GET = route({ access: { kind: "session" } }, async ({ app, actor, params }) => {
  if (!uuid.safeParse(params.ticketId).success) throw fail("RESOURCE_NOT_FOUND");
  const ticket = await findVisible(app, actor, eq(tickets.publicId, params.ticketId));
  return json(await ticketSla(app, actor, ticket));
});
