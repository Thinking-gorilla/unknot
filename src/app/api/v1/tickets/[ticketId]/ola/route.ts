import { json, route } from "@/server/http/route";
import { ticketOla } from "@/server/services/ola";

/** 티켓의 팀 OLA 구간(API 명세 22.4). */
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor, params }) => json(await ticketOla(app, actor, params.ticketId)));
