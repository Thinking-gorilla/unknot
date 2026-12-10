import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z.string().url(),
  BUILD_ID: z.string().min(1).default("local"),
  // 상태 확인의 상세(버전, 워커 상태)를 볼 때 쓰는 값. 비어 있으면 운영에서는 상세를 주지 않는다.
  HEALTH_TOKEN: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(24).optional()),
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
