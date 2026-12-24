import { json, route } from "@/server/http/route";
import { anthropicInput, saveAnthropic } from "@/server/services/service-connections";

export const PUT = route({ access: { kind: "session", roles: ["admin"], reauth: true }, body: anthropicInput }, async ({ app, actor, body, requestId }) =>
  json(await saveAnthropic(app, actor, body, requestId)),
);
