import { parseArgs } from "node:util";
import { localOrigin, localRequest } from "./local.mjs";

const { positionals } = parseArgs({ allowPositionals: true });
const password = process.env.UNKNOT_QA_PASSWORD ?? "unknot-dev-password-1";

let origin;
try {
  if (positionals.length > 1) throw new Error("주소는 하나만 입력하세요.");
  origin = localOrigin(positionals[0]);
} catch {
  console.error("로컬 HTTP 주소 하나를 입력하세요. 예시 http://localhost:18080");
  process.exit(2);
}

async function request(path, { cookie, body, json = true } = {}) {
  const response = await localRequest(origin, path, { cookie, body, json });
  const contentType = response.headers.get("content-type") ?? "";
  if (json && contentType.includes("application/json")) {
    const data = await response.json().catch(() => null);
    return { status: response.status, data, headers: response.headers };
  }
  await response.body?.cancel();
  return { status: response.status, headers: response.headers };
}

const checks = [];
function record(step, expected, result, observed) {
  checks.push({ step, expected, result, observed });
}

async function check(step, expected, observe) {
  try {
    const { passed, observed, value } = await observe();
    record(step, expected, passed ? "통과" : "실패", observed);
    return passed ? value : undefined;
  } catch {
    record(step, expected, "차단", "요청에 응답하지 않았거나 연결이 끊겼습니다.");
    return undefined;
  }
}

async function signIn(email, role) {
  const response = await request("/api/v1/auth/login", { body: { email, password } });
  const cookie = response.headers.getSetCookie().map((header) => header.split(";", 1)[0]).join("; ");
  if (response.status !== 200 || !cookie) {
    return { passed: false, observed: `로그인 HTTP ${response.status}${cookie ? "" : ", 세션 쿠키 없음"}` };
  }
  const session = await request("/api/v1/auth/session", { cookie });
  const matches = session.data?.user?.role === role && session.data?.user?.email === email;
  return {
    passed: session.status === 200 && matches,
    observed: `세션 HTTP ${session.status}, 계정·역할 ${matches ? "일치" : "불일치"}`,
    value: cookie,
  };
}

await check("서버 준비", "HTTP 200, 웹·DB·워커 정상", async () => {
  const { status, data } = await request("/api/v1/health");
  const state = ["ok", "degraded"].includes(data?.status) ? data.status : "확인 불가";
  return { passed: status === 200 && state === "ok", observed: `HTTP ${status}, 상태 ${state}` };
});

const loginPage = await check("로그인 페이지", "HTTP 200, HTML 응답", async () => {
  const { status, headers } = await request("/login", { json: false });
  const html = headers.get("content-type")?.includes("text/html");
  return { passed: status === 200 && html, observed: `HTTP ${status}, HTML ${html ? "확인" : "없음"}`, value: true };
});

const needsLogin = await check("비로그인 세션 조회", "HTTP 401 AUTH_REQUIRED", async () => {
  const { status, data } = await request("/api/v1/auth/session");
  const authRequired = data?.error?.code === "AUTH_REQUIRED";
  return { passed: status === 401 && authRequired, observed: `HTTP ${status}, AUTH_REQUIRED ${authRequired ? "확인" : "없음"}`, value: true };
});

async function checkRole(label, email, role, expectedStatus) {
  const sessionExpected = `${role} 세션 확인`;
  const ticketsExpected = expectedStatus === 200 ? "HTTP 200, 티켓 목록" : "HTTP 403 ACTION_NOT_ALLOWED";
  const listLabel = `${label} 티켓 ${expectedStatus === 200 ? "조회" : "접근 차단"}`;
  const cookie = loginPage && needsLogin
    ? await check(`${label} 로그인`, sessionExpected, () => signIn(email, role))
    : undefined;
  if (!loginPage || !needsLogin) {
    record(`${label} 로그인`, sessionExpected, "차단", "로그인 페이지와 인증 API를 먼저 확인하세요.");
  }
  if (!cookie) {
    record(listLabel, ticketsExpected, "차단", "세션이 준비되지 않았습니다.");
    return;
  }
  await check(listLabel, ticketsExpected, async () => {
    const { status, data } = await request("/api/v1/tickets?scope=all&limit=1", { cookie });
    const expectedBody = expectedStatus === 200 ? Array.isArray(data?.items) : data?.error?.code === "ACTION_NOT_ALLOWED";
    return { passed: status === expectedStatus && expectedBody, observed: `HTTP ${status}, 기대 응답 ${expectedBody ? "확인" : "불일치"}` };
  });
}

await checkRole("관리자", "admin@unknot.test", "admin", 200);
await checkRole("고객 A", "user@customer-a.test", "customer", 403);

console.log(`# unknot 로컬 QA\n\n- 주소 \`${origin}\`\n- 실행 시각 ${new Date().toISOString()}\n`);
console.log("| 단계 | 기대 결과 | 판정 | 관찰 결과 |");
console.log("| --- | --- | --- | --- |");
for (const { step, expected, result, observed } of checks) {
  console.log(`| ${step} | ${expected} | ${result} | ${observed} |`);
}
if (checks.some(({ result }) => result !== "통과")) process.exitCode = 1;
