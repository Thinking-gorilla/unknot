import { z } from "zod";

const blank = (v: unknown) => (v === "" ? undefined : v);
const optional = (inner: z.ZodString) => z.preprocess(blank, inner.optional());

const schema = z.object({
  DATABASE_URL: z.string().url(),
  BUILD_ID: z.string().min(1).default("local"),
  // 상태 확인의 상세(버전, 워커 상태)를 볼 때 쓰는 값. 비어 있으면 운영에서는 상세를 주지 않는다.
  HEALTH_TOKEN: optional(z.string().min(24)),
  // 서비스 주소. Origin 검사, 쿠키 이름, 메일 링크에 쓴다.
  APP_URL: z.preprocess(blank, z.string().url().default("http://localhost:3000")),
  // 세션·커서 서명, 집계 키 HMAC, 일회용 토큰 계산.
  AUTH_SECRET: z.string().min(32),
  // 발신 IP를 읽을 머리글. cloudflare 는 CF-Connecting-IP, none 은 전달 머리글을 믿지 않는다.
  TRUSTED_PROXY: z.preprocess(blank, z.enum(["cloudflare", "none"]).default("none")),
  STORAGE_ENDPOINT: optional(z.string().url()),
  STORAGE_PUBLIC_ENDPOINT: optional(z.string().url()),
  STORAGE_REGION: z.preprocess(blank, z.string().default("auto")),
  STORAGE_BUCKET: optional(z.string().min(1)),
  STORAGE_ACCESS_KEY_ID: optional(z.string().min(1)),
  STORAGE_SECRET_ACCESS_KEY: optional(z.string().min(1)),
  MAIL_FROM: z.preprocess(blank, z.string().default("unknot <no-reply@unknot.local>")),
  SMTP_URL: optional(z.string().min(1)),
  // 메일 답장을 받는 도메인(코드·상태 정의서 13.5). 비우면 회신 주소를 넣지 않는다.
  MAIL_INBOUND_DOMAIN: optional(z.string().min(3)),
  TURNSTILE_SITE_KEY: optional(z.string().min(1)),
  TURNSTILE_SECRET_KEY: optional(z.string().min(1)),
  JIRA_URL: optional(z.string().url()),
  JIRA_EMAIL: optional(z.string().email()),
  JIRA_TOKEN: optional(z.string().min(1)),
  MCP_JIRA_PROJECTS: optional(z.string().min(1)),
  // GitHub App(API 명세 14.1). 하나라도 없으면 GitHub 기능을 끈다.
  GITHUB_APP_ID: optional(z.string().min(1)),
  GITHUB_APP_SLUG: optional(z.string().min(1)),
  GITHUB_APP_PRIVATE_KEY: optional(z.string().min(1)),
  GITHUB_CLIENT_ID: optional(z.string().min(1)),
  GITHUB_CLIENT_SECRET: optional(z.string().min(1)),
  GITHUB_WEBHOOK_SECRET: optional(z.string().min(16)),
  GITHUB_API_URL: z.preprocess(blank, z.string().url().default("https://api.github.com")),
  // AI 분류 추천(코드·상태 정의서 12.1). 비우면 추천을 끈다.
  ANTHROPIC_API_KEY: optional(z.string().min(1)),
  AI_TRIAGE_MODEL: z.preprocess(blank, z.string().min(1).default("claude-haiku-5-5")),
});

export type Env = z.infer<typeof schema>;

/** 필요한 환경 값이 없으면 시작 시점에 바로 실패한다. */
export function readEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const names = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
    throw new Error(`환경 값이 없거나 잘못됐습니다: ${names}`);
  }
  return parsed.data;
}
