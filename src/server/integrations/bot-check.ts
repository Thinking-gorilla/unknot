import type { Env } from "../env";

export type BotCheck = {
  siteKey: string | null;
  /** binding 은 토큰을 받은 자리(양식 주소 또는 위젯 키), hostname 은 토큰을 받은 사이트의 호스트 이름이다. */
  verify(token: string, expected: { binding: string; hostname: string; source: string }): Promise<boolean>;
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
        if (expected.source !== "unknown" && !expected.source.includes("/")) body.set("remoteip", expected.source);
        const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
          method: "POST",
          body,
          signal: AbortSignal.timeout(5_000),
        });
        const result = (await response.json()) as { success?: boolean; hostname?: string; cdata?: string };
        if (!result.success) return false;
        // 다른 양식·다른 사이트에서 받은 토큰을 거절한다. 시험용 키는 hostname 을 주지 않는다.
        if (result.cdata !== undefined && result.cdata !== "" && result.cdata !== expected.binding) return false;
        if (production && result.hostname !== expected.hostname) return false;
        return true;
      } catch {
        return false;
      }
    },
  };
}
