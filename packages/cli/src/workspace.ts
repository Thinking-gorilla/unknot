import { isAbsolute } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { z } from "zod";
import { loadToken, readConfig } from "./store.js";

export async function connectWorkspace() {
  const server = (process.env.UNKNOT_SERVER ?? readConfig().server ?? "").replace(/\/+$/, "");
  const root = process.env.UNKNOT_REPO;
  const plan = process.env.UNKNOT_QA_PLAN;
  if (!server || !root || !isAbsolute(root) || (plan && !isAbsolute(plan))) {
    throw Error("서버 주소와 UNKNOT_REPO, 선택한 QA 계획의 절대 경로를 확인하세요.");
  }
  const url = new URL(server);
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
    throw Error("HTTPS 또는 로컬 서버 주소를 지정하세요.");
  }
  const token = loadToken(server);
  if (!token) throw Error("unknot login으로 MCP 허용 토큰을 설정하세요.");
  delete process.env.UNKNOT_TOKEN;
  let verify: string[] | undefined;
  try {
    if (process.env.UNKNOT_VERIFY_ARGV) verify = z.array(z.string().min(1)).min(1).parse(JSON.parse(process.env.UNKNOT_VERIFY_ARGV));
  } catch {
    throw Error("UNKNOT_VERIFY_ARGV에 문자열로 구성된 JSON 배열을 입력하세요.");
  }
  const client = new Client({ name: "unknot-local", version: "0.2.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(server + "/api/v1/mcp"), {
    requestInit: { headers: { authorization: "Bearer " + token }, redirect: "error" },
  }));
  const names = new Set((await client.listTools()).tools.map((t) => t.name));
  if (!names.has("get_task") || !names.has("update_task")) throw Error("MCP 사용 및 프로젝트 읽기·쓰기 권한이 필요합니다.");
  const remote = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
    const first = Array.isArray(result.content) ? result.content[0] : undefined;
    if (first?.type !== "text") throw Error("서버 MCP 응답을 확인하세요.");
    const data = JSON.parse(first.text);
    if (result.isError) throw Error(data.error?.message ?? "서버 MCP 요청 실패");
    return data;
  };
  return { config: { root, plan, verify }, remote, client, names };
}
