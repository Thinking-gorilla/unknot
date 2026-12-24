import { jiraClient } from "./shared/jira.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);
export type Source = { url: string; title: string };

export const searchJira = (jql: string) => jiraClient(process.env).search(jql);

export async function collectSource(url: string): Promise<Source> {
  const github = url.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)$/);
  if (github) {
    const { stdout } = await execute("gh", ["api", "repos/" + github[1] + "/issues/" + github[2], "--jq", "select(.pull_request == null) | .title"]);
    if (!stdout.trim()) throw Error("GitHub 이슈를 확인하세요.");
    return { url, title: stdout.trim().slice(0, 500) };
  }
  return jiraClient(process.env).get(url);
}

export function checkPostTarget(url: string) {
  if (!url.startsWith("https://github.com/")) jiraClient(process.env).keyOf(url);
}

export async function postSource(url: string, note: string, minutes?: number, createdAt?: string) {
  const github = url.match(/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)$/);
  if (github) {
    if (minutes) throw Error("공수 전송은 Jira 이슈에서 지원합니다.");
    const { stdout } = await execute("gh", ["api", "repos/" + github[1] + "/issues/" + github[2] + "/comments", "-f", "body=" + note, "--jq", ".id"]);
    return stdout.trim();
  }
  return jiraClient(process.env).post(url, note, minutes, createdAt);
}
