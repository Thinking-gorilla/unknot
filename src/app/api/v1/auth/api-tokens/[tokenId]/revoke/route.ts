import { noContent, route } from "@/server/http/route";
import { uuid } from "@/server/http/input";
import * as tokens from "@/server/services/tokens";

export const POST = route({ access: { kind: "session" } }, async ({ app, actor, params, requestId }) => {
  await tokens.revokeToken(app, actor, uuid.safeParse(params.tokenId).data ?? "00000000-0000-0000-0000-000000000000", true, requestId);
  return noContent();
});
