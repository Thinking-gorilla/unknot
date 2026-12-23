import { z } from "zod";
import { fail } from "@/server/http/errors";
import type { Actor } from "../auth/actor";
import type { App } from "../app";
import { redact } from "@/server/integrations/ai";
import { activeLinks, canWriteProject, usableRepo } from "@/server/services/development";
import { findProject, getTask, updateTask } from "@/server/services/projects";

const codePath = z.string().trim().min(1).max(450)
  .regex(/^[\w가-힣.()\[\]@/ -]+\.(?:[cm]?[jt]sx?|vue|svelte|py|rb|go|rs|java|kt|swift|php|cs|cpp|c|h|sql|css|scss|html)$/i)
  .refine((path) => path.split("/").every((part) => part && !part.startsWith(".")));
export const analysisInput = z.strictObject({ expectedVersion: z.number().int().positive(), repo: z.string().max(250), paths: z.array(codePath).min(1).max(3) });

export async function analyzeTask(app: App, actor: Actor, taskId: string, body: z.infer<typeof analysisInput>, requestId: string) {
  const task = await getTask(app, actor, taskId);
  if (task.version !== body.expectedVersion) throw fail("VERSION_CONFLICT");
  const project = await findProject(app.db, actor, task.projectId);
  if (!await canWriteProject(app.db, actor, project.id)) throw fail("ACTION_NOT_ALLOWED");
  if (!app.github?.taskCode) throw fail("GITHUB_NOT_CONFIGURED");
  if (!app.ai?.analyzeCode) throw fail("CODE_ANALYSIS_DISABLED");
  const link = (await activeLinks(app.db, project.id)).find(({ repo }) => repo.fullName === body.repo);
  const target = await usableRepo(app.db, link?.repo.id ?? null);
  if (!target) throw fail("REPOSITORY_NOT_USABLE");
  const code = await app.github.taskCode(target.installation.installationId, body.repo, body.paths)
    .catch(() => { throw fail("CODE_ANALYSIS_FAILED"); });
  const files = body.paths.map((path, i) => ({ path, source: redact(code.files[i]).text }));
  const result = await app.ai.analyzeCode({
    title: redact(task.title).text, description: redact(task.description ?? "").text, files,
  }).catch(() => { throw fail("CODE_ANALYSIS_FAILED"); });
  const references = result.evidence.filter(({ path, line }) => {
    const file = files.find((item) => item.path === path);
    return file && line > 0 && line <= file.source.split("\n").length;
  }).slice(0, 30).map(({ path, line }) => path + ":" + line);
  const note = redact(result.note).text.trim().slice(0, 6000);
  if (!references.length || !note) throw fail("CODE_ANALYSIS_FAILED");
  return updateTask(app, actor, task.id, { expectedVersion: task.version,
    work: { kind: "analysis", repo: body.repo, sha: code.sha, files: references, note } }, requestId);
}
