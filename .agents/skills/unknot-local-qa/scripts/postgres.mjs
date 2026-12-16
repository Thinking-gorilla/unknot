import { execFileSync } from "node:child_process";
import { setTimeout } from "node:timers/promises";
import { Client } from "pg";

const docker = (args) => execFileSync("docker", args, { encoding: "utf8", timeout: 30_000 }).trim();

export async function temporaryPostgres() {
  const name = "unknot_qa_test";
  const id = docker([
    "run", "--rm", "-d", "--tmpfs", "/var/lib/postgresql/data", "-p", "127.0.0.1::5432",
    "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "-e", `POSTGRES_DB=${name}`, "postgres:17",
  ]);
  const close = () => { docker(["stop", id]); };
  try {
    const address = docker(["port", id, "5432/tcp"]);
    const url = `postgres://postgres@${address}/${name}`;
    for (let attempt = 0; attempt < 30; attempt++) {
      if (await postgresReady(url)) return { url, close };
      await setTimeout(1_000);
    }
    throw new Error("임시 PostgreSQL이 준비되지 않았습니다.");
  } catch (error) {
    close();
    throw error;
  }
}

async function postgresReady(url) {
  // Check authentication and database creation from the host before handing it to Vitest.
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 1_000 });
  try {
    await client.connect();
    return true;
  } catch {
    return false;
  } finally {
    await client.end();
  }
}
