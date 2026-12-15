import { z } from "zod";
import type { ReleaseBranches } from "@/lib/release-plans";
import type { App } from "../app";
import { fail } from "../http/errors";
import { GitHubError } from "../integrations/github";
import { usableRepo, type RepoLink } from "./development";

const branchName = z.string().trim().min(1).max(255).refine((name) =>
  name !== "@" && !name.startsWith("-") && !name.endsWith(".") &&
  !name.includes("..") && !name.includes("@{") &&
  !Array.from(name).some((char) => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127 || "~^:?*[\\".includes(char)) &&
  name.split("/").every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock")),
);
const environments = ["dev", "stage", "prod"] as const;

export const releaseBranchesInput = z.strictObject({ dev: branchName, stage: branchName, prod: branchName }).superRefine((names, ctx) => {
  for (const field of environments) {
    if (environments.some((other) => other !== field && names[field] === names[other])) {
      ctx.addIssue({ code: "custom", path: [field], params: { code: "DUPLICATE" } });
    }
  }
});

export function branchMapOf(link: RepoLink): ReleaseBranches | null {
  return link.devBranch && link.stageBranch && link.prodBranch ? { dev: link.devBranch, stage: link.stageBranch, prod: link.prodBranch } : null;
}

export const releaseBranchColumns = (branches: ReleaseBranches) => ({ devBranch: branches.dev, stageBranch: branches.stage, prodBranch: branches.prod });

export async function readReleaseGitHub<T>(app: App, repoId: number, read: (github: NonNullable<App["github"]>, installation: number, fullName: string) => Promise<T>) {
  if (!app.github) throw fail("GITHUB_NOT_CONFIGURED");
  const connection = await usableRepo(app.db, repoId);
  if (!connection) throw fail("REPOSITORY_NOT_USABLE");
  try {
    return await read(app.github, connection.installation.installationId, connection.repo.fullName);
  } catch (error) {
    if (error instanceof GitHubError) throw fail("GITHUB_LOOKUP_FAILED");
    throw error;
  }
}

export async function verifyReleaseBranches(app: App, repoId: number, branches: ReleaseBranches) {
  const existing = await readReleaseGitHub(app, repoId, (github, installation, repo) =>
    github.existingBranches(installation, repo, Object.values(branches)),
  );
  const missing = environments.filter((environment) => !existing.includes(branches[environment]));
  if (missing.length) throw fail("VALIDATION_FAILED", { fields: missing.map((environment) => ({ field: "releaseBranches." + environment, code: "NOT_ALLOWED" })) });
}
