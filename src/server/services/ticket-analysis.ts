import { and, desc, eq, ilike, or } from "drizzle-orm";
import type { AnalysisIssue, TicketAnalysis } from "@/lib/ticket-analysis";
import type { App } from "../app";
import { knowledgeArticles, ticketMessages, tickets, triageRuns } from "../db/schema";
import { invalid } from "../http/errors";
import { redact, type TriageInput, type TriageResult } from "../integrations/ai";
import { sha256 } from "../security/keys";
import type { Db } from "./accounts";
import { activeLinks, usableRepo } from "./development";

type Ticket = typeof tickets.$inferSelect;
const REPOSITORIES_TO_LOOK_UP = 6;
const RELATED_ISSUES_PER_REPOSITORY = 30;
const IGNORED_TERMS = new Set(["error", "issue", "bug", "문제", "오류", "발생", "합니다", "됩니다", "주세요"]);

const clean = (value: string | null | undefined, max: number) => redact((value ?? "").slice(0, max * 2)).text.trim().slice(0, max);
const terms = (value: string) => [...new Set((value.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((term) => !IGNORED_TERMS.has(term)))];

export async function analysisInput(db: Db, ticket: Ticket) {
  const replies = ticket.requesterUserId ? await db.select({ id: ticketMessages.id, body: ticketMessages.body }).from(ticketMessages)
    .where(and(eq(ticketMessages.ticketId, ticket.id), eq(ticketMessages.authorUserId, ticket.requesterUserId), eq(ticketMessages.visibility, "public")))
    .orderBy(desc(ticketMessages.id)).limit(3) : [];
  const fields = [
    ["환경", ticket.environment], ["재현 절차", ticket.reproSteps], ["기대한 결과", ticket.expectedResult], ["완료 기준", ticket.doneCriteria],
  ].filter(([, value]) => !!value).map(([label, value]) => `${label}\n${value}`);
  return {
    key: sha256(JSON.stringify([ticket.projectId, ticket.customerId, ticket.title, ticket.body, fields, replies.map((reply) => reply.id)])),
    body: [ticket.body, ...fields, ...replies.reverse().map((reply) => `요청자의 추가 설명\n${reply.body.slice(0, 1000)}`)].join("\n\n").slice(0, 30_000),
  };
}

type Evidence = {
  context: NonNullable<TriageInput["context"]>;
  repositories: Map<string, { id: string; label: string; fullName: string }>;
  issues: Map<string, AnalysisIssue>;
  knowledge: Map<string, { title: string; slug: string }>;
  issueLookupIncomplete: boolean;
};

export async function collectAnalysisEvidence(app: App, ticket: Ticket, title: string, body: string): Promise<Evidence> {
  const keywords = terms(`${title} ${body}`).slice(0, 16);
  const links = ticket.projectId && app.github ? await activeLinks(app.db, ticket.projectId) : [];
  const usable = (await Promise.all(links.map(async ({ link, repo }) => {
    const target = await usableRepo(app.db, repo.id);
    return target ? { link, ...target } : null;
  }))).filter((row) => row !== null);
  const repositories = new Map(usable.map(({ link, repo }, i) => [`repo_${i + 1}`, { id: repo.publicId, label: link.label, fullName: repo.fullName }]));
  const repositoryContext = usable.map(({ link, repo }, i) => ({
    key: `repo_${i + 1}`, label: clean(link.label, 30), name: repo.fullName, responsibilities: link.routingNotes ? clean(link.routingNotes, 1000) : null,
  }));

  const score = (text: string) => keywords.filter((keyword) => text.toLowerCase().includes(keyword)).length;
  const targets = usable.map((target, index) => ({ target, index }))
    .sort((a, b) => score(b.target.repo.fullName + " " + b.target.link.label + " " + b.target.link.routingNotes) -
      score(a.target.repo.fullName + " " + a.target.link.label + " " + a.target.link.routingNotes))
    .slice(0, REPOSITORIES_TO_LOOK_UP);
  const issueResults = !keywords.length || !app.github ? [] : await Promise.allSettled(targets.map(async ({ target, index }) => {
    const found = await app.github!.listIssues(target.installation.installationId, target.repo.fullName, { limit: RELATED_ISSUES_PER_REPOSITORY });
    return found.filter((issue) => issue.state === "open" && score(issue.title) >= 2)
      .sort((a, b) => score(b.title) - score(a.title)).slice(0, 4).map((issue) => ({
        key: `repo_${index + 1}_issue_${issue.number}`, repositoryKey: `repo_${index + 1}`, title: clean(issue.title, 256),
        issue: { repositoryId: target.repo.publicId, repository: target.repo.fullName, number: issue.number,
          title: clean(issue.title, 256), url: `https://github.com/${target.repo.fullName}/issues/${issue.number}` },
      }));
  }));
  const candidates = issueResults.flatMap((result) => result.status === "fulfilled" ? result.value : []);

  const articles = !keywords.length ? [] : await app.db.select({ slug: knowledgeArticles.slug, title: knowledgeArticles.title, body: knowledgeArticles.body })
    .from(knowledgeArticles).where(and(eq(knowledgeArticles.organizationId, ticket.organizationId),
      eq(knowledgeArticles.status, "published"), eq(knowledgeArticles.audience, "public"),
      or(...keywords.slice(0, 8).map((word) => ilike(knowledgeArticles.title, `%${word}%`))),
    )).orderBy(desc(knowledgeArticles.publishedAt)).limit(5);
  const knowledge = new Map(articles.map((article, i) => [`doc_${i + 1}`, { slug: article.slug, title: clean(article.title, 200) }]));

  return {
    context: {
      repositories: repositoryContext,
      issues: candidates.map(({ key, repositoryKey, title }) => ({ key, repositoryKey, title })),
      knowledge: articles.map((article, i) => ({ key: `doc_${i + 1}`, title: clean(article.title, 200), excerpt: clean(article.body, 1200) })),
    },
    repositories, knowledge, issues: new Map(candidates.map(({ key, issue }) => [key, issue])),
    issueLookupIncomplete: !!links.length && (!keywords.length || usable.length > targets.length || issueResults.some((result) => result.status === "rejected")),
  };
}

export function saveAnalysis(result: TriageResult, evidence: Evidence, projectId: number | null, inputKey: string): TicketAnalysis | null {
  if (!result.analysis) return null;
  const reply = result.analysis;
  const issueDraftAllowed = reply.category === "suspected_bug" || reply.category === "improvement";
  const title = clean(reply.draftTitle, 256);
  const summary = clean(reply.draftSummary, 5000);
  const repositories = new Map<string, TicketAnalysis["repositories"][number]>();
  for (const { key, role, reason } of reply.repositories.slice(0, 8)) {
    const repo = evidence.repositories.get(key);
    if (repo && !repositories.has(repo.id) && clean(reason, 500)) repositories.set(repo.id, { ...repo, role, reason: clean(reason, 500) });
  }
  const issues = [...new Set(reply.issueKeys)].flatMap((key) => {
    const issue = evidence.issues.get(key);
    return issue ? [issue] : [];
  }).slice(0, 6);
  return {
    projectId, inputKey, category: reply.category,
    cause: clean(reply.cause, 1000), solution: clean(reply.solution, 1800),
    checks: reply.checks.map((check) => clean(check, 400)).filter(Boolean).slice(0, 5),
    question: clean(reply.question, 800) || null,
    draft: issueDraftAllowed && title && summary ? { title, summary } : null,
    repositories: issueDraftAllowed ? [...repositories.values()] : [],
    issues,
    references: [...new Set(reply.knowledgeKeys)].flatMap((key) => {
      const reference = evidence.knowledge.get(key);
      return reference ? [reference] : [];
    }),
    issueLookupIncomplete: evidence.issueLookupIncomplete,
  };
}

export async function currentRoutingAnalysis(db: Db, ticket: Ticket, runId: string | number) {
  const [run] = await db.select().from(triageRuns)
    .where(eq(triageRuns.ticketId, ticket.id)).orderBy(desc(triageRuns.id)).limit(1);
  const analysis = run?.analysis;
  if (!analysis || (run.publicId !== runId && run.id !== runId) || run.status !== "succeeded"
    || analysis.projectId !== ticket.projectId || analysis.inputKey !== (await analysisInput(db, ticket)).key) return null;
  return { run, analysis };
}

export async function routingAnalysis(db: Db, ticket: Ticket, runId: string) {
  const result = await currentRoutingAnalysis(db, ticket, runId);
  if (!result) throw invalid("runId", "NOT_ALLOWED");
  return result;
}
