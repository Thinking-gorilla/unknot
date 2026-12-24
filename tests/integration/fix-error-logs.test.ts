import { sql } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { App } from "@/server/app";
import type { Actor } from "@/server/auth/actor";
import { staffEventStream } from "@/server/services/staff-events";
import { runSteps } from "@/worker/runtime";
import { createTestApp } from "../helpers/app";
import { APP_URL } from "../helpers/db";

/** 오류 로그에 질의 매개변수(이메일, 본문)가 남지 않는지, 삼키던 오류가 기록되는지. */
const t = createTestApp();
const EMAIL = "secret-person@logs.test";
const failingQuery = () => t.db.execute(sql`select ${EMAIL}::text::int`);

afterEach(() => vi.restoreAllMocks());
afterAll(t.close);

describe("오류 로그", () => {
  it("워커 단계의 질의가 실패해도 매개변수를 남기지 않는다", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(runSteps("시험", { broken: failingQuery })).rejects.toThrow("1개 단계 실패");
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0].every((part) => typeof part === "string")).toBe(true);
    const line = logged.mock.calls[0].join(" ");
    expect(line).toContain("[worker] 시험: broken 실패");
    expect(line).toContain("22P02");
    expect(line).not.toContain(EMAIL);
  });

  it("직원 알림 스트림은 세션 조회가 실패하면 기록을 남기고 닫는다", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const app = { ...t.app, auth: { ...t.app.auth, api: { ...t.app.auth.api, getSession: failingQuery } } } as unknown as App;
    const actor = { userId: 1, organizationId: 1, role: "admin" } as Actor;
    const response = staffEventStream(app, actor, new Request(`${APP_URL}/x`, { headers: { cookie: "unknot_session=anything" } }));
    // 스트림이 닫혀야 본문을 끝까지 읽을 수 있다.
    const body = await response.text();
    expect(body).toContain("retry: 3000");
    expect(body).not.toContain("event:");
    const lines = logged.mock.calls.map((parts) => parts.join(" "));
    expect(lines.filter((line) => line.startsWith("[staff-events] 세션 확인 실패"))).toHaveLength(1);
    expect(lines.join("\n")).not.toContain(EMAIL);
  });
});
