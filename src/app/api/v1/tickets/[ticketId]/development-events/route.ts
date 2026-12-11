import { eq } from "drizzle-orm";
import { tickets } from "@/server/db/schema";
import { fail } from "@/server/http/errors";
import { uuid } from "@/server/http/input";
import { json, route } from "@/server/http/route";
import { isStaff } from "@/server/auth/actor";
import { developmentEvents } from "@/server/services/deployments";
import { findVisible } from "@/server/services/tickets";

/** 티켓 개발 이벤트: Project 등록, CI 검사, 릴리스·배포·승인·롤백(API 명세 19.2). */
export const GET = route({ access: { kind: "session" } }, async ({ app, actor, params }) => {
  if (!uuid.safeParse(params.ticketId).success) throw fail("RESOURCE_NOT_FOUND");
  const ticket = await findVisible(app, actor, eq(tickets.publicId, params.ticketId));
  if (!isStaff(actor.role)) throw fail("ACTION_NOT_ALLOWED");
  return json(await developmentEvents(app, ticket));
});
