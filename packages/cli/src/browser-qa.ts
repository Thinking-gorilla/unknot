import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { executionSignal } from "./engineering.js";
import { chromium, type Browser } from "playwright-core";
import { z } from "zod";

const text = z.string().min(1).max(2000);
const step = z.strictObject({ selector: text, fill: z.string().max(2000).optional(), click: z.boolean().optional() });
const scenarioSchema = z.strictObject({ path: text, steps: z.array(step).max(50).optional(), selector: text, text: text.refine((value) => !!value.trim()) });
const address = z.url({ protocol: /^https?$/ });
/** 시험 계획 파일의 형식. 모르는 칸이 있거나 값이 빠지면 실행하지 않는다. */
export const planSchema = z.strictObject({ before: address, after: address, change: scenarioSchema, regression: z.array(scenarioSchema).min(1).max(30) });
type Scenario = z.infer<typeof scenarioSchema>;

async function scenario(browser: Browser, url: string, commit: string, test: Scenario, output: string) {
  const origin = new URL(url).origin;
  const target = new URL(test.path, url);
  if (target.origin !== origin || !/^https?:$/.test(target.protocol) || !test.text?.trim()) throw Error("QA 주소와 기대 문구를 확인하세요.");
  const page = await browser.newPage({ serviceWorkers: "block" });
  try {
    page.setDefaultTimeout(15000);
    await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    // 웹소켓은 위 규칙을 지나지 않는다. 같은 출처(ws·wss는 http·https로 본다)만 서버에 잇고 나머지는 닫는다.
    await page.routeWebSocket(/.*/, (socket) => {
      if (new URL(socket.url().replace(/^ws/, "http")).origin === origin) socket.connectToServer();
      else void socket.close();
    });
    const response = await page.goto(target.href);
    if (!response?.ok() || response.headers()["x-commit-sha"] !== commit) {
      throw Error("시험 화면의 X-Commit-SHA가 대상 커밋과 일치해야 합니다. " + commit);
    }
    for (const step of test.steps ?? []) {
      const element = page.locator(step.selector);
      if (step.fill !== undefined) await element.fill(step.fill);
      if (step.click) await element.click();
    }
    const result = page.locator(test.selector);
    await result.waitFor({ state: "visible" });
    await result.filter({ hasText: test.text }).waitFor({ state: "visible", timeout: 3000 })
      .catch((error) => { if (error.name !== "TimeoutError") throw error; });
    const matched = (await result.innerText()).includes(test.text);
    await page.screenshot({ path: output, fullPage: true });
    return matched;
  } finally {
    await page.close();
  }
}

export async function browserQa(file: string, directory: string, before: string, after: string) {
  let plan: z.infer<typeof planSchema>;
  try {
    plan = planSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    const issue = error instanceof z.ZodError ? error.issues[0] : undefined;
    throw Error("QA 계획 파일을 확인하세요. before·after 주소와 수정 시나리오(change), 회귀 시나리오(regression)가 필요합니다."
      + (issue ? " 위치: " + (issue.path.join(".") || "파일") : ""));
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const signal = executionSignal.getStore();
  signal?.throwIfAborted();
  const browser = await chromium.launch({ channel: "chrome" });
  const abort = () => { void browser.close().catch(() => undefined); };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    signal?.throwIfAborted();
    const reproduced = !await scenario(browser, plan.before, before, plan.change, join(directory, "before.png"));
    const fixed = await scenario(browser, plan.after, after, plan.change, join(directory, "after.png"));
    const results = [];
    for (const [i, test] of plan.regression.entries()) {
      results.push(await scenario(browser, plan.after, after, test, join(directory, "regression-" + (i + 1) + ".png")));
    }
    const regression = results.every(Boolean);
    const note = ["수정 전 재현 " + (reproduced ? "성공" : "실패"), "수정 후 " + (fixed ? "통과" : "실패"),
      "회귀 " + results.filter(Boolean).length + "/" + results.length].join(" · ");
    return { reproduced, fixed, regression, note };
  } finally {
    signal?.removeEventListener("abort", abort);
    await browser.close();
  }
}
