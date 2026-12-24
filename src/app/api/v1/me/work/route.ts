import { json, route } from "@/server/http/route";
import { myTasks } from "@/server/services/my-work";

/** 내 업무(API 명세 28장). */
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor }) => json(await myTasks(app, actor)));
