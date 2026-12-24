import { isAbsolute } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { RemoteError } from "./errors.js";
import { checkServer } from "./server-url.js";
import { deviceIdFor, loadToken, readConfig } from "./store.js";
import { CLI_VERSION } from "./version.js";

/** 서버 MCP 호출의 실패를 다시 시도할 수 있는지 알 수 있는 형태로 바꾼다. */
export function remoteError(error: unknown) {
  if (error instanceof RemoteError) return error;
  const { code, message } = error as { code?: unknown; message?: string };
  // 전송 계층 오류는 HTTP 상태와 응답 본문을 메시지에 담는다(StreamableHTTPError). 본문은 서버의 오류 형식이다.
  if (typeof code === "number" && code >= 400 && code < 600) {
    let body: { error?: { code?: string; message?: string; retryAt?: string | null } } = {};
    try { body = JSON.parse((message ?? "").slice((message ?? "").indexOf("{"))); } catch { /* 본문이 JSON이 아님 */ }
    const retryAt = body.error?.retryAt ? Date.parse(body.error.retryAt) : NaN;
    return new RemoteError(body.error?.message ?? "서버 MCP 요청 실패 HTTP " + code,
      { status: code, code: body.error?.code, retryAt: Number.isNaN(retryAt) ? undefined : retryAt });
  }
  return new RemoteError("서버에 연결할 수 없습니다: " + (message ?? "알 수 없는 오류").split("\n")[0].slice(0, 200));
}

export async function connectWorkspace() {
  const address = process.env.UNKNOT_SERVER ?? readConfig().server ?? "";
  const root = process.env.UNKNOT_REPO;
  const plan = process.env.UNKNOT_QA_PLAN;
  if (!address || !root || !isAbsolute(root) || (plan && !isAbsolute(plan))) {
    throw Error("서버 주소와 UNKNOT_REPO, 선택한 QA 계획의 절대 경로를 확인하세요.");
  }
  const server = checkServer(address);
  const token = loadToken(server);
  if (!token) throw Error("unknot login으로 MCP 허용 토큰을 설정하세요.");
  delete process.env.UNKNOT_TOKEN;
  let verify: string[] | undefined;
  try {
    if (process.env.UNKNOT_VERIFY_ARGV) verify = z.array(z.string().min(1)).min(1).parse(JSON.parse(process.env.UNKNOT_VERIFY_ARGV));
  } catch {
    throw Error("UNKNOT_VERIFY_ARGV에 문자열로 구성된 JSON 배열을 입력하세요.");
  }
  return { config: { root, plan, verify }, ...await connectServer(server, token) };
}

/** 서버의 MCP에 연결한다. 개발 권한이 있는 개인 토큰인지 함께 확인한다. */
export async function connectServer(server: string, token: string) {
  const client = new Client({ name: "unknot-local", version: CLI_VERSION });
  await client.connect(new StreamableHTTPClientTransport(new URL(server + "/api/v1/mcp"), {
    requestInit: { headers: { authorization: "Bearer " + token }, redirect: "error" },
  })).catch((error) => { throw remoteError(error); });
  const names = new Set((await client.listTools()).tools.map((t) => t.name));
  if (!names.has("get_task") || !names.has("update_task")) throw Error("MCP 사용 및 프로젝트 읽기·쓰기 권한이 필요합니다.");
  const remote = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 }).catch((error) => { throw remoteError(error); });
    const first = Array.isArray(result.content) ? result.content[0] : undefined;
    if (first?.type !== "text") throw new RemoteError("서버 MCP 응답을 확인하세요.", { status: 502 });
    let data;
    try { data = JSON.parse(first.text); } catch { throw new RemoteError("서버 MCP 응답을 확인하세요.", { status: 502 }); }
    if (result.isError) {
      const retryAt = data.error?.retryAt ? Date.parse(data.error.retryAt) : NaN;
      throw new RemoteError(data.error?.message ?? "서버 MCP 요청 실패",
        { code: data.error?.code ?? "UNKNOWN", retryAt: Number.isNaN(retryAt) ? undefined : retryAt });
    }
    return data;
  };
  // 장치 ID는 여기서 만든다. 토큰을 이 함수 밖으로 내보내지 않는다.
  return { remote, client, names, deviceId: (path: string) => deviceIdFor(server, path, token) };
}
