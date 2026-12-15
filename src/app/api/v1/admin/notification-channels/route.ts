import { json, route } from "@/server/http/route";
import * as channels from "@/server/services/channels";

/** 외부 알림 채널(API 명세 24.3). 관리자 전용, 세션 전용. */
export const GET = route({ access: { kind: "session", roles: ["admin"] } }, async ({ app, actor }) => json(await channels.listChannels(app, actor)));

export const POST = route({ access: { kind: "session", roles: ["admin"], reauth: true }, body: channels.channelInput }, async ({ app, actor, body, requestId }) =>
  json(await channels.createChannel(app, actor, body, requestId), 201),
);
