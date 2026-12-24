import { createHmac, createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { readEnv } from "@/server/env";
import { createGitHub, GitHubError, verifyWebhookSignature } from "@/server/integrations/github";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const env = readEnv({
  DATABASE_URL: "postgres://x:y@127.0.0.1:1/x",
  AUTH_SECRET: "x".repeat(40),
  GITHUB_APP_ID: "123",
  GITHUB_APP_SLUG: "unknot-test",
  GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs1", format: "pem" }).toString().replace(/\n/g, "\\n"),
  GITHUB_CLIENT_ID: "cid",
  GITHUB_CLIENT_SECRET: "csecret",
  GITHUB_WEBHOOK_SECRET: "webhook-secret-0123456789",
} as unknown as NodeJS.ProcessEnv);

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };

/** 경로별 응답을 정하는 가짜 fetch. 받은 요청을 기록한다. */
function stubFetch(routes: Record<string, (call: Call) => Response | Promise<Response>>) {
  const calls: Call[] = [];
  const doFetch = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const call = { url, method: init.method ?? "GET", headers: Object.fromEntries(new Headers(init.headers).entries()), body: init.body ? JSON.parse(String(init.body)) : null };
    calls.push(call);
    const key = Object.keys(routes).find((k) => `${call.method} ${url}`.includes(k));
    if (!key) throw new Error(`예상하지 못한 요청: ${call.method} ${url}`);
    return routes[key](call);
  }) as typeof fetch;
  return { doFetch, calls };
}

const token = () => Response.json({ token: "ghs_installation", expires_at: new Date(Date.now() + 3_600_000).toISOString() }, { status: 201 });

describe("GitHub App 클라이언트", () => {
  it("설정이 하나라도 없으면 만들지 않는다", () => {
    expect(createGitHub({ ...env, GITHUB_WEBHOOK_SECRET: undefined })).toBeNull();
  });

  it("앱 JWT로 설치 토큰을 받아 이슈를 만들고, 토큰은 재사용한다", async () => {
    const { doFetch, calls } = stubFetch({
      "POST https://api.github.com/app/installations/9/access_tokens": token,
      "POST https://api.github.com/repos/acme/app/issues": () =>
        Response.json({ number: 7, html_url: "https://github.com/acme/app/issues/7", state: "open", state_reason: null, body: "b", performed_via_github_app: { slug: "unknot-test" } }, { status: 201 }),
    });
    const gh = createGitHub(env, doFetch)!;
    const issue = await gh.createIssue(9, "acme/app", { title: "t", body: "b" });
    expect(issue).toEqual({ number: 7, url: "https://github.com/acme/app/issues/7", state: "open", stateReason: null, body: "b", byApp: true, title: "", labels: [], milestone: null, assignees: [] });
    await gh.createIssue(9, "acme/app", { title: "t", body: "b" });
    expect(calls.filter((c) => c.url.endsWith("/access_tokens"))).toHaveLength(1);

    // 앱 JWT: RS256, iss = 앱 ID
    const jwt = calls[0].headers.authorization.replace("Bearer ", "");
    const [head, payload, signature] = jwt.split(".");
    expect(JSON.parse(Buffer.from(payload, "base64url").toString())).toMatchObject({ iss: "123" });
    expect(createVerify("RSA-SHA256").update(`${head}.${payload}`).verify(publicKey, Buffer.from(signature, "base64url"))).toBe(true);
    expect(calls[1].headers).toMatchObject({ authorization: "token ghs_installation", "x-github-api-version": "2022-11-28" });
    expect(calls[1].body).toEqual({ title: "t", body: "b" });
  });

  it("응답을 이관 오류 종류로 나눈다", async () => {
    const kindOf = async (response: () => Response | Promise<Response>) => {
      const gh = createGitHub(env, stubFetch({ access_tokens: token, "/issues": response }).doFetch)!;
      return gh.createIssue(9, "acme/app", { title: "t", body: "b" }).then(
        () => "ok",
        (error: GitHubError) => error.kind,
      );
    };
    expect(await kindOf(() => new Response("{}", { status: 422 }))).toBe("rejected");
    expect(await kindOf(() => new Response("{}", { status: 403 }))).toBe("permission");
    expect(await kindOf(() => new Response("{}", { status: 404 }))).toBe("permission");
    expect(await kindOf(() => new Response("{}", { status: 429 }))).toBe("temporary");
    expect(await kindOf(() => new Response("{}", { status: 503 }))).toBe("temporary");
    // 502·500 은 만들었는지 알 수 없다.
    expect(await kindOf(() => new Response("{}", { status: 502 }))).toBe("unknown");
    expect(
      await kindOf(() => {
        throw new TypeError("fetch failed");
      }),
    ).toBe("unknown");
  });

  it("식별표 대조는 앱이 만든 이슈만 앱 작성으로 표시하고 PR은 뺀다", async () => {
    const { doFetch, calls } = stubFetch({
      access_tokens: token,
      "/search/issues": () =>
        Response.json({
          items: [
            { number: 1, html_url: "u1", state: "open", state_reason: null, body: "x <!-- unknot:transfer:abc -->", performed_via_github_app: { slug: "unknot-test" } },
            { number: 2, html_url: "u2", state: "open", state_reason: null, body: "x <!-- unknot:transfer:abc -->", performed_via_github_app: null },
            { number: 3, html_url: "u3", state: "open", state_reason: null, body: "abc", pull_request: {} },
          ],
        }),
    });
    const found = await createGitHub(env, doFetch)!.findIssuesByMarker(9, "acme/app", "abc");
    expect(found.map((i) => [i.number, i.byApp])).toEqual([
      [1, true],
      [2, false],
    ]);
    expect(decodeURIComponent(calls[1].url)).toContain('repo:acme/app is:issue in:body "abc"');
  });

  it("설치 복귀는 사용자 인증으로 그 설치에 접근할 수 있는지 확인한다", async () => {
    const { doFetch } = stubFetch({
      "https://github.com/login/oauth/access_token": () => Response.json({ access_token: "ghu_user" }),
      "/user/installations": (call) => {
        expect(call.headers.authorization).toBe("Bearer ghu_user");
        return Response.json({ installations: [{ id: 9, account: { login: "acme", type: "Organization" } }] });
      },
    });
    const gh = createGitHub(env, doFetch)!;
    expect(await gh.verifyInstallation("code", 9)).toEqual({ accountLogin: "acme", accountType: "Organization" });
    expect(await gh.verifyInstallation("code", 10)).toBeNull();
  });

  it("PR이 닫는 이슈는 같은 저장소의 것만 돌려준다", async () => {
    const { doFetch } = stubFetch({
      access_tokens: token,
      "/graphql": () =>
        Response.json({
          data: { repository: { pullRequest: { closingIssuesReferences: { nodes: [{ number: 4, repository: { nameWithOwner: "acme/app" } }, { number: 5, repository: { nameWithOwner: "other/app" } }] } } } },
        }),
    });
    expect(await createGitHub(env, doFetch)!.closingIssues(9, "acme/app", 12)).toEqual([4]);
  });

  it("웹훅 서명은 원본 바이트로 확인한다", () => {
    const raw = new TextEncoder().encode('{"a": 1}');
    const good = `sha256=${createHmac("sha256", "s3cret").update(raw).digest("hex")}`;
    expect(verifyWebhookSignature("s3cret", raw, good)).toBe(true);
    expect(verifyWebhookSignature("s3cret", new TextEncoder().encode('{"a":1}'), good)).toBe(false);
    expect(verifyWebhookSignature("s3cret", raw, null)).toBe(false);
    expect(verifyWebhookSignature("s3cret", raw, "sha1=abc")).toBe(false);
  });
});

describe("개인 토큰 클라이언트", () => {
  const personal = { token: "github_pat_x", login: "Octo" };
  const none = { ...env, GITHUB_APP_ID: undefined };

  it("App 설정 없이 토큰으로 요청하고, 식별표가 있는 본인 이슈만 unknot 것으로 본다", async () => {
    const issue = (number: number, login: string, body: string) => ({ number, html_url: "u", state: "open", state_reason: null, body, user: { login } });
    const { doFetch, calls } = stubFetch({
      "GET https://api.github.com/user/repos": () => Response.json([{ id: 1, full_name: "acme/app", private: true }]),
      "GET https://api.github.com/repos/acme/app/issues": () => Response.json([
        issue(1, "octo", "직접 쓴 이슈"), issue(2, "octo", "본문 <!-- unknot:task:abc -->"), issue(3, "other", "<!-- unknot:task:abc -->"),
      ]),
    });
    const gh = createGitHub(none, doFetch, personal)!;
    expect(await gh.listRepositories(-5)).toEqual([{ repoId: 1, fullName: "acme/app", isPrivate: true }]);
    expect((await gh.listIssues(-5, "acme/app", {})).map((i) => i.byApp)).toEqual([false, true, false]);
    expect(calls.every((c) => c.headers.authorization === "token github_pat_x")).toBe(true);
    expect(await gh.verifyInstallation("code", 1)).toBeNull();
    expect(calls).toHaveLength(2);
  });

  it("PR 검사는 Actions의 마지막 실행과 커밋 상태로 판단한다", async () => {
    const run = (workflow_id: number, status: string, conclusion: string | null) => ({ workflow_id, event: "pull_request", status, conclusion });
    const check = async (runs: object[], status = { state: "pending", total_count: 0 }, total = runs.length) => {
      const { doFetch, calls } = stubFetch({
        "/graphql": () => Response.json({ data: { repository: { pullRequest: { headRefOid: "abc", baseRefOid: "b", headRefName: "f", isCrossRepository: false, merged: false, closed: false, reviewDecision: null,
          latestOpinionatedReviews: { nodes: [], pageInfo: { hasNextPage: false } }, reviews: { nodes: [] } } } } }),
        "/actions/runs?head_sha=abc": () => Response.json({ total_count: total, workflow_runs: runs }),
        "/commits/abc/status": () => Response.json(status),
      });
      const result = await createGitHub(none, doFetch, personal)!.taskReview!(-5, "acme/app", 3);
      expect(JSON.stringify(calls[0].body)).not.toContain("statusCheckRollup");
      return result.checksOk;
    };
    expect(await check([])).toBe(true);
    expect(await check([run(1, "completed", "success"), run(1, "completed", "failure"), run(2, "completed", "skipped")])).toBe(true);
    expect(await check([run(1, "completed", "failure"), run(1, "completed", "success")])).toBe(false);
    expect(await check([run(1, "in_progress", null)])).toBe(false);
    expect(await check([run(1, "completed", "success")], { state: "failure", total_count: 1 })).toBe(false);
    expect(await check([run(1, "completed", "success")], undefined, 101)).toBe(false);
  });
});
