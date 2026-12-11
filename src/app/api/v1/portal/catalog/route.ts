import { json, route } from "@/server/http/route";
import { portalCatalog } from "@/server/services/request-config";

/** 포털 진입점과 등록 양식 유형(API 명세 21.1). */
export const GET = route({ access: { kind: "session" } }, async ({ app, actor }) => json(await portalCatalog(app, actor)));
