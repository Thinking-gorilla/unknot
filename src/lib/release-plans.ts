export const RELEASE_ENVIRONMENTS = ["stage", "prod"] as const;
export const MAX_RELEASE_BRANCHES = 50;
export const MAX_RELEASE_NOTES = 12000;

export type ReleaseEnvironment = (typeof RELEASE_ENVIRONMENTS)[number];
export type ReleaseBranches = { dev: string; stage: string; prod: string };
export const DEPLOYMENT_ENVIRONMENT_DEFAULTS = { stage: "staging", prod: "production" } as const;
export type ReleaseKind = "standard" | "hotfix";

export type ReleaseCandidate = {
  number: number;
  branch: string;
  sha: string;
  title: string;
  state: "open" | "merged";
};

export type ReleaseReference = { kind: "commit" | "tag" | "configuration"; ref: string; reason: string };
export type ReleasePromotion = {
  stageId: string;
  stageName: string;
  branches: ReleaseCandidate[];
  references: ReleaseReference[];
  reason: string;
};
export type ReleaseQa = { status: "passed" | "failed" | "stale"; at: string; note: string; changes: number[] };
export type MergeBack = { number: number; sha: string; at: string; note: string };
export type ReleaseDeployment = {
  id: string;
  kind: "deployment" | "rollback";
  result: "success" | "failure";
  environment: string;
  version: string | null;
  commitSha: string | null;
  url: string | null;
  at: string;
  rolledBackAt: string | null;
};
export type ReleaseAttempt = ReleaseDeployment & { evidence: string | null; scopeVersion: number; rollback: ReleaseDeployment | null };
export type ReleaseStatus = "pending" | "failed" | "deployed" | "rolled_back" | "scope_changed";

export type ReleasePlan = {
  id: string;
  environment: ReleaseEnvironment;
  sourceBranch: string;
  targetBranch: string;
  name: string;
  notes: string;
  branches: ReleaseCandidate[];
  references: ReleaseReference[];
  kind: ReleaseKind;
  groupName: string | null;
  deploymentEnvironment: string;
  scopeVersion: number;
  promotion: ReleasePromotion | null;
  qa: ReleaseQa | null;
  mergeBackBranch: string | null;
  mergeBack: MergeBack | null;
  attempts: ReleaseAttempt[];
  status: ReleaseStatus;
  version: number;
  updatedAt: string;
};

export type ReleaseGroup = {
  name: string;
  repositories: {
    repositoryId: string;
    repositoryName: string;
    stage: { name: string; status: ReleaseStatus } | null;
    prod: { name: string; status: ReleaseStatus } | null;
  }[];
};

export const RELEASE_STATUS_LABELS: Record<ReleaseStatus, string> = {
  pending: "배포 확인 대기", failed: "배포 실패", deployed: "배포 확인", rolled_back: "롤백됨", scope_changed: "범위 변경 · 재확인 필요",
};
