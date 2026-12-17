export const PROJECT_ENVIRONMENTS = ["dev", "stage", "prod"] as const;
export type ProjectEnvironment = (typeof PROJECT_ENVIRONMENTS)[number];

export const PROJECT_ENVIRONMENT_LABELS: Record<ProjectEnvironment, string> = {
  dev: "개발",
  stage: "검증",
  prod: "운영",
};

export type OverviewDeployment = {
  id: string;
  kind: "deployment" | "rollback";
  result: "success" | "failure";
  environment: string | null;
  ref: string | null;
  version: string | null;
  commitSha: string | null;
  occurredAt: string;
  rolledBackAt: string | null;
};

export type EnvironmentDeployment = {
  configuredBranch: string | null;
  current: OverviewDeployment | null;
  latest: OverviewDeployment | null;
  releaseNotes: { id: string; name: string; notes: string }[];
};

export type ProjectDeploymentOverview = {
  items: {
    repository: { id: string; label: string; fullName: string };
    environments: Record<ProjectEnvironment, EnvironmentDeployment>;
  }[];
};
