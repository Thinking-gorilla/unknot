import { json, route } from "@/server/http/route";
import { myPcs } from "@/server/services/local-pcs";

/** 본인 PC와 등록한 저장소 폴더(API 명세 30장). */
export const GET = route({ access: { kind: "session", roles: ["admin", "agent"] } }, async ({ app, actor }) => json(await myPcs(app, actor)));
