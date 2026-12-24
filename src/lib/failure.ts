import { ApiFailure, failureText, fieldText } from "@/lib/api";

/** 실패를 한 줄로. 칸마다의 이유가 있으면 괄호 안에 잇는다(같은 말은 한 번만). */
export const failureLine = (error: unknown) => {
  const fields = error instanceof ApiFailure ? error.fields.map((field) => fieldText(field.code)).filter(Boolean) : [];
  return `${failureText(error)}${fields.length ? ` (${[...new Set(fields)].join(" ")})` : ""}`;
};
