import { z } from "zod";
import { ApiError, type FieldCode, type FieldError } from "./errors";

const blankToNull = (value: unknown) => (typeof value === "string" && value.trim() === "" ? null : value);

/** PostgreSQL 의 text 는 NUL 문자를 담지 못한다. 여기서 거르지 않으면 저장할 때 500 이 된다. */
const noNul = (value: string) => !value.includes("\0");

/** 앞뒤 공백을 지운 필수 문자열. */
export const text = (max: number, min = 1) => z.string().trim().min(min).max(max).refine(noNul);
/** 빈 문자열은 null 로 본다. */
export const optionalText = (max: number) => z.preprocess(blankToNull, z.string().trim().max(max).refine(noNul).nullish());
/** 안쪽 공백과 줄바꿈을 그대로 두는 본문. */
export const bodyText = (max: number) => z.string().max(max).refine((v) => v.trim().length > 0, { params: { code: "REQUIRED" } }).refine(noNul);
export const email = z.string().trim().toLowerCase().min(3).max(254).pipe(z.email());
export const optionalEmail = z.preprocess(blankToNull, email.nullish());
export const uuid = z.uuid();
export const password = z.string().min(1).max(1024);

function fieldCode(issue: z.core.$ZodIssue): FieldCode {
  const custom = (issue as { params?: { code?: FieldCode } }).params?.code;
  if (custom) return custom;
  switch (issue.code) {
    case "invalid_type":
      return issue.input === undefined || issue.input === null ? "REQUIRED" : "INVALID_FORMAT";
    case "too_small":
      return issue.origin === "string" && Number(issue.minimum) <= 1 ? "REQUIRED" : "TOO_SHORT";
    case "too_big":
      return "TOO_LONG";
    case "invalid_value":
      return "NOT_ALLOWED";
    default:
      return "INVALID_FORMAT";
  }
}

/** 정의하지 않은 필드는 INVALID_REQUEST, 값 오류는 칸별 코드와 함께 VALIDATION_FAILED. */
export function parseInput<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  if (result.error.issues.some((issue) => issue.code === "unrecognized_keys")) throw new ApiError("INVALID_REQUEST");
  const fields: FieldError[] = [];
  for (const issue of result.error.issues) {
    const field = issue.path.join(".") || "body";
    if (!fields.some((f) => f.field === field)) fields.push({ field, code: fieldCode(issue) });
  }
  throw new ApiError("VALIDATION_FAILED", { fields });
}

/** 목록의 limit: 1~100, 기본 20. 범위 밖이면 기본값. */
export function limitOf(params: URLSearchParams) {
  const value = Number(params.get("limit"));
  return Number.isInteger(value) && value >= 1 && value <= 100 ? value : 20;
}

export const csv = (params: URLSearchParams, name: string) =>
  (params.get(name) ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
