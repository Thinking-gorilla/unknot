import { json, route } from "@/server/http/route";
import * as config from "@/server/services/request-config";

/** 요청 양식 설정(API 명세 21.2). */
export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await config.getRequestConfig(app, actor)));

export const PUT = route({ access: { kind: "session", roles: ["admin"] }, body: config.requestConfigInput }, async ({ app, actor, body, requestId }) =>
  json(await config.putRequestConfig(app, actor, body, requestId)),
);
