import { expect, it } from "vitest";
import { githubBlocked, jiraBlocked, type ProjectConnections } from "@/lib/project-connections";

const ready: ProjectConnections = {
  github: { app: true, account: "demo", status: "active", allowed: 2, linked: 1 },
  jira: { site: "https://demo.atlassian.net", keys: ["CL"], source: "settings" },
  me: { member: true, jira: true, github: "octo" },
};

it("GitHub 는 앞에서부터 처음 막힌 단계 하나만 알린다", () => {
  const by = (github: Partial<ProjectConnections["github"]>, me: Partial<ProjectConnections["me"]> = {}) =>
    githubBlocked({ ...ready, github: { ...ready.github, ...github }, me: { ...ready.me, ...me } });
  expect(by({})).toBeNull();
  expect(by({ app: false, account: null, allowed: 0, linked: 0 })?.text).toContain("설정되지");
  expect(by({ account: null, status: null, allowed: 0, linked: 0 })?.text).toContain("설치되지");
  expect(by({ status: "suspended" })?.text).toContain("중지");
  expect(by({ allowed: 0, linked: 0 })?.by).toBe("settings");
  expect(by({ linked: 0 })?.by).toBe("owner");
  expect(by({}, { github: null })?.by).toBe("me");
});

it("Jira 는 조직, 키, 본인 계정 순서로 본다", () => {
  expect(jiraBlocked(ready)).toBeNull();
  expect(jiraBlocked({ ...ready, jira: { site: null, keys: [], source: null } })?.by).toBe("settings");
  expect(jiraBlocked({ ...ready, jira: { ...ready.jira, keys: [] } })?.by).toBe("keys");
  expect(jiraBlocked({ ...ready, me: { ...ready.me, jira: false } })?.by).toBe("me");
});
