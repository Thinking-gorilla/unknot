#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createLocalMcp } from "./local-mcp.js";
import { connectWorkspace } from "./workspace.js";

async function main() {
  const { config, remote, client } = await connectWorkspace();
  const local = createLocalMcp(config, remote);
  process.stdin.once("end", () => { void client.close(); });
  await local.connect(new StdioServerTransport());
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "로컬 MCP 시작 실패");
  process.exitCode = 1;
});
