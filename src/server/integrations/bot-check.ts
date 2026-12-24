import type { Env } from "../env";

export type BotCheck = {
  siteKey: string | null;
  /**
   * binding 은 토큰을 받은 자리(양식 주소 또는 위젯 키), hostname 은 토큰을 받은 사이트의 호스트 이름이다.
   * attempt 는 같은 제출이면 같은 UUID 다. 토큰은 한 번만 쓸 수 있으므로, 같은 제출이 동시에 두 번 와도 둘 다 통과하게 제공자에게 알린다.
   */
  verify(token: string, expected: { binding: string; hostname: string; source: string; attempt?: string }): Promise<boolean>;
};

/** Cloudflare Turnstile. 키가 없으면 운영에서는 모두 거절하고, 개발에서는 빈 값이 아닌 토큰을 받는다. */
export function createBotCheck(env: Env): BotCheck {
  const secret = env.TURNSTILE_SECRET_KEY;
  const production = process.env.NODE_ENV === "production";
  return {
    siteKey: env.TURNSTILE_SITE_KEY ?? null,
    async verify(token, expected) {
      if (!token) return false;
      if (!secret) return !production;
      try {
        const body = new URLSearchParams({ secret, response: token });
        if (expected.attempt) body.set("idempotency_key", expected.attempt);
        if (expected.source !== "unknown" && !expected.source.includes("/")) body.set("remoteip", expected.source);
        const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
          method: "POST",
          body,
          signal: AbortSignal.timeout(5_000),
        });
        const result = (await response.json()) as { success?: boolean; hostname?: string; cdata?: string };
        if (!result.success) return false;
        // 다른 양식·다른 사이트에서 받은 토큰을 거절한다. 화면과 위젯은 언제나 cData 에 양식 주소·위젯 키를 넣으므로
        // 운영에서는 값이 비어 있어도 거절한다(비워 보내 대조를 건너뛰지 못하게). 시험용 키는 cdata·hostname 을 주지 않는다.
        const bound = result.cdata ?? "";
        if (production ? bound !== expected.binding : bound !== "" && bound !== expected.binding) return false;
        if (production && result.hostname !== expected.hostname) return false;
        return true;
      } catch {
        return false;
      }
    },
  };
}
