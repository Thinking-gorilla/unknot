import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect } from "vitest";
import { POST } from "@/app/api/v1/mcp/route";

export async function runLocalMcpTest(token: string, taskId: string) {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "unknot-mcp-")));
  const root = join(folder, "sample");
  const http = createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/api/v1/mcp") { res.writeHead(405).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const response = await POST(new Request("http://localhost:3000/api/v1/mcp", {
      method: "POST", headers: req.headers as Record<string, string>, body: Buffer.concat(chunks),
    }));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(await response.text());
  });
  const client = new Client({ name: "test", version: "1" });
  try {
    await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
    const address = http.address();
    if (!address || typeof address === "string") throw Error("시험 서버 시작 실패");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: folder, stdio: "ignore" });
    git("init", "-b", "main", root);
    git("-C", root, "config", "user.email", "test@example.test");
    git("-C", root, "config", "user.name", "fixture");
    git("-C", root, "config", "commit.gpgsign", "false");
    git("-C", root, "remote", "add", "origin", "https://github.com/demo/web.git");
    git("-C", root, "commit", "--allow-empty", "-m", "initial");
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: ["--import", "tsx", resolve("packages/cli/src/mcp.ts")],
      env: { UNKNOT_TOKEN: token, UNKNOT_REPO: root, UNKNOT_SERVER: "http://127.0.0.1:" + address.port,
        UNKNOT_VERIFY_ARGV: JSON.stringify([process.execPath, "-e", "console.log('stdout test')"]) },
    }));
    const call = (name: string, args: object = {}) => client.callTool({ name, arguments: { taskId, ...args } });
    const success = async (name: string, args: object = {}) => {
      const result = await call(name, args);
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
      return JSON.parse((result.content as { text: string }[])[0].text).untrustedContent.output;
    };
    expect((await client.listTools()).tools).toHaveLength(9);
    expect((await call("prepare_task_branch")).isError).toBe(true);
    const [dir] = await success("prepare_task_branch", { confirm: true });
    expect(dir).toBe(join(folder, ".unknot-sample-" + taskId));
    await writeFile(join(dir, "sample.ts"), "export const count = 1;");
    expect((await call("commit_task_code", { confirm: true, files: ["../sample.ts"], note: "test" })).isError).toBe(true);
    await success("commit_task_code", { confirm: true, files: ["sample.ts"], note: "test" });
    expect((await call("preview_task_pr", { base: "main" })).isError).toBe(true);
    expect((await call("verify_task_code", { confirm: true, command: "echo" })).isError).toBe(true);
    await success("verify_task_code", { confirm: true });
    const preview = await success("preview_task_pr", { base: "main" });
    expect(JSON.parse(preview.at(-1)).confirmation).toBeTruthy();
    const status = JSON.parse((await success("local_task_status"))[0]);
    expect(status.branch).toBe("unknot/" + taskId);
    // AI 분석·수정 도구는 대상 파일을 지정해야 하고, 저장소 밖·숨김 경로와 모르는 제공자는 받지 않는다.
    for (const name of ["analyze_local_code", "edit_task_code"]) {
      expect((await call(name, { confirm: true })).isError).toBe(true);
      expect((await call(name, { confirm: true, files: ["../sample.ts"] })).isError).toBe(true);
      expect((await call(name, { confirm: true, files: [".env"] })).isError).toBe(true);
      expect((await call(name, { confirm: true, files: ["sample.ts"], provider: "sh" })).isError).toBe(true);
      expect((await call(name, { confirm: true, files: Array(9).fill("sample.ts") })).isError).toBe(true);
    }
  } finally {
    await client.close();
    http.close();
    await rm(folder, { recursive: true, force: true });
  }
}
