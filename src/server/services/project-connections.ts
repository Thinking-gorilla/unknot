import { and, eq, isNull, sql } from "drizzle-orm";
import type { ProjectConnections } from "@/lib/project-connections";
import type { App } from "../app";
import type { Actor } from "../auth/actor";
import { projectMembers, projectRepositories } from "../db/schema";
import { installationView } from "./github";
import { jiraSite, myAccounts } from "./jira-accounts";
import { findProject } from "./project-repositories";
import { jiraKeysOf } from "./service-connections";

/** 프로젝트에서 GitHub 와 Jira 를 쓸 수 있는지(API 명세 29장). 조직·프로젝트·본인 설정을 한 번에 본다. */
export async function projectConnections(app: App, actor: Actor, projectId: string): Promise<ProjectConnections> {
  const project = await findProject(app.db, actor, projectId);
  const [github, accounts, [{ linked }], member] = await Promise.all([
    installationView(app, actor),
    myAccounts(app, actor),
    app.db.select({ linked: sql<number>`count(*)::int` }).from(projectRepositories).where(and(eq(projectRepositories.projectId, project.id), isNull(projectRepositories.removedAt))),
    app.db.select({ id: projectMembers.userId }).from(projectMembers).where(and(eq(projectMembers.projectId, project.id), eq(projectMembers.userId, actor.userId))),
  ]);
  return {
    github: {
      app: github.configured,
      account: github.installation?.accountLogin ?? null,
      status: github.installation?.status ?? null,
      allowed: github.repositories.filter((repo) => repo.accessible && repo.allowed).length,
      linked,
    },
    jira: { site: jiraSite(app), ...jiraKeysOf(app, project) },
    me: { member: member.length > 0, jira: !!accounts.jira?.usable, github: accounts.github },
  };
}
