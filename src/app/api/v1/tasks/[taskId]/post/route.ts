import { json, route } from "@/server/http/route";
import { postEntry, postInput } from "@/server/services/task-sources";

/** 투입시간·해결 방법을 원본 이슈에 남긴다(API 명세 28장). confirmation 이 없으면 미리보기다. */
export const POST = route({ access: { kind: "session", roles: ["admin", "agent"] }, body: postInput }, async ({ app, actor, params, body, requestId }) =>
  json(await postEntry(app, actor, { ...body, taskId: params.taskId }, requestId)),
);
