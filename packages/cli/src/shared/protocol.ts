import { z } from "zod";

/**
 * 서버와 로컬 에이전트가 주고받는 형식. 서버(src/lib/agent.ts), 브라우저 화면, CLI가 같은 파일을 읽는다.
 * 이 폴더의 다른 파일이나 Node 전용 모듈을 가져오지 않는다.
 *
 * 형식을 바꾸면(칸 추가·삭제, 동작 추가, 뜻 변경) PROTOCOL_VERSION을 올린다. 서버는 다른 번호의 실행기를 받지 않는다.
 */
export const PROTOCOL_VERSION = 3;
export const OUTDATED_MESSAGE = "로컬 에이전트와 서버의 버전이 다릅니다. 서버와 같은 커밋에서 pnpm cli:build 를 실행하고 에이전트를 다시 시작하세요.";

export const actions = {
  classify: "업무 분류", analyze: "원인 분석", prepare: "작업 브랜치 준비", edit: "코드 수정",
  review: "코드 리뷰", flow: "분석 → 수정 → 리뷰", status: "변경 내용 확인", commit: "커밋",
  verify: "코드 검증", preview: "PR 미리보기", publish: "Push 및 PR 생성", qaPlan: "QA 시나리오 제안",
  qa: "브라우저 QA", summary: "해결 방법 정리",
} as const;
export type Action = keyof typeof actions;
export const providers = { codex: "Codex CLI", claude: "Claude Code", gemini: "Gemini CLI", ollama: "Ollama", lmstudio: "LM Studio" };
const provider = z.enum(["codex", "claude", "gemini", "ollama", "lmstudio"]);
const model = z.string().trim().max(160).regex(/^$|^[a-zA-Z0-9_][\w./:@+-]*$/);
export const choice = z.strictObject({ provider, model });
export type Choice = z.infer<typeof choice>;
export const aiStages = ["classify", "analyze", "edit", "review", "qaPlan", "summary"] as const;
export type Stage = typeof aiStages[number];
const stage = z.enum(aiStages);
export const identity = z.strictObject({
  name: z.string().trim().min(1).max(100),
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/).max(250),
  path: z.string().max(500), verify: z.boolean(), qa: z.boolean(),
  // login: CLI가 로그인돼 있는지. 확인할 수 없는 도구는 비운다. 계정 이름은 보내지 않는다.
  tools: z.array(z.strictObject({ provider, models: z.array(model).max(100), login: z.boolean().optional() })).max(5),
});
export type Identity = z.infer<typeof identity>;
export type Device = Identity & { id: string };
export const filePath = z.string().trim().min(1).max(400).regex(/^[\w가-힣.()\[\]@/ -]+$/)
  .refine((path) => path.split("/").every((part) => part && !part.startsWith(".") && part !== "node_modules"));
export const specSchema = z.strictObject({
  action: z.enum(Object.keys(actions) as [Action, ...Action[]]),
  paths: z.array(filePath).max(8).default([]),
  choices: z.partialRecord(stage, choice).default({}),
  note: z.string().trim().max(500).optional(),
  base: z.string().regex(/^[\w][\w./-]{0,150}$/).optional(),
  confirmation: z.uuid().optional(),
  includeDiff: z.boolean().default(false),
});
export type Spec = z.infer<typeof specSchema>;
export const stagesFor = (action: Action): Stage[] => action === "flow" ? ["analyze", "edit", "review"] :
  aiStages.filter((s) => s === action);
export const canStop = (action: Action) => stagesFor(action).length > 0 || action === "verify" || action === "qa";
export function validateSpec(spec: Spec, device: Identity) {
  const { action, paths, choices } = spec;
  if (["edit", "flow", "commit", "analyze"].includes(action) && !paths.length) throw Error("대상 파일을 지정하세요.");
  if (action === "commit" && !spec.note) throw Error("커밋 메시지가 필요합니다.");
  if (action === "verify" && !device.verify) throw Error("검증 명령이 설정되지 않았습니다.");
  if (action === "qa" && !device.qa) throw Error("QA 계획 파일이 설정되지 않았습니다.");
  if (["preview", "publish"].includes(action) && !spec.base) throw Error("대상 브랜치가 필요합니다.");
  if (action === "publish" && !spec.confirmation) throw Error("먼저 PR 미리보기를 실행하세요.");
  for (const key of stagesFor(action)) {
    const value = choices[key];
    const tool = device.tools.find((item) => item.provider === value?.provider);
    if (!value || !tool || (tool.models.length && !tool.models.includes(value.model))) throw Error("사용 가능한 AI와 모델을 선택하세요.");
  }
}
export const reportSchema = z.strictObject({
  jobId: z.uuid(), log: z.string().max(5000),
  finish: z.enum(["success", "failed", "cancelled"]).optional(),
  result: z.string().max(18000).optional(), diff: z.string().max(15000).optional(), confirmation: z.uuid().optional(),
});
export type Report = z.infer<typeof reportSchema>;
export type Assignment = { id: string; taskId: string; version: number; spec: Spec };
export type Job = Assignment & {
  deviceId: string; state: "queued" | "running" | "stopping" | "success" | "failed" | "cancelled";
  createdAt: string; report: Report | null;
};
export const active = (state: Job["state"]) => ["queued", "running", "stopping"].includes(state);
export type AgentView = { devices: Device[]; jobs: Job[] };
