import { json, route } from "@/server/http/route";
import { servicesView } from "@/server/services/service-connections";

/** 외부 서비스 연결(API 명세 26장). 관리자 세션 전용. */
export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await servicesView(app, actor)));
