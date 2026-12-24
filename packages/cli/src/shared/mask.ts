/**
 * 서버와 CLI가 함께 쓰는 가림 함수. 이 폴더의 파일은 서로를 가져오지 않고 Node 전용 모듈도 쓰지 않는다
 * (웹 서버, 브라우저 번들, CLI 빌드가 같은 파일을 읽는다).
 *
 * AI 제공자나 서버로 글을 보내기 전에 개인정보와 비밀값을 자리표시로 바꾼다. 건수만 남긴다(FSD §8 A-16).
 * 직렬화(JSON.stringify)하기 전의 칸마다 적용한다. 직렬화한 뒤에 적용하면 따옴표 이스케이프가 깨진다.
 * 줄 수는 바꾸지 않는다. 분석 근거의 줄 번호가 원본과 어긋나지 않게 하기 위해서다.
 */
export type MaskCounts = { email: number; phone: number; rrn: number; card: number; secret: number };
/** text: 사람이 쓴 글. code: 소스 코드와 diff(따옴표 안의 값만 비밀값으로 본다). */
export type MaskKind = "text" | "code";

const PLACEHOLDER = /\[(?:secret|email|phone|rrn|card)\]/;
export const placeholders = ["[secret]", "[email]", "[phone]", "[rrn]", "[card]"] as const;

const KEYWORD = "(?:password|passwd|pwd|token|api[_-]?key|secret)(?![a-z])[\\w-]{0,40}[\"']?\\s*[=:]\\s*";
const assigned = {
  // 글에서는 따옴표가 없어도 값으로 본다(password=hunter2).
  text: new RegExp(`(${KEYWORD})("[^"\\n]*"|'[^'\\n]*'|[^\\s&,;]+)`, "gi"),
  // 코드에서는 따옴표로 묶은 값만 가린다. `token: string`, `token = read(req)` 같은 식은 그대로 둔다.
  code: new RegExp(`(${KEYWORD})("[^"\\n]+"|'[^'\\n]+'|\`[^\`\\n]+\`)`, "gi"),
};

export function redact(input: string, kind: MaskKind = "text") {
  let text = input;
  const counts: MaskCounts = { email: 0, phone: 0, rrn: 0, card: 0, secret: 0 };
  const swap = (pattern: RegExp, key: keyof MaskCounts, replace: string | ((...m: string[]) => string | null)) => {
    text = text.replace(pattern, (...m) => {
      const next = typeof replace === "string" ? replace : replace(...(m as string[]));
      if (next === null) return m[0] as string;
      counts[key]++;
      return next;
    });
  };
  // 여러 줄에 걸친 키는 줄 수를 유지한 채 가린다.
  swap(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "secret",
    (all) => "[secret]" + "\n".repeat(all.split("\n").length - 1));
  swap(/((?:bearer)\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "secret", (_all, head) => `${head}[secret]`);
  // 코드에서는 숫자가 섞인 값만 토큰으로 본다(sk-loading-spinner 같은 이름을 가리지 않는다).
  swap(kind === "code" ? /\b(?:unk_|gh[pousr]_|github_pat_|glpat-|sk-|xox[abprs]-)(?=[\w-]*\d)[\w-]{10,}/g
    : /\b(?:unk_|gh[pousr]_|github_pat_|glpat-|sk-|xox[abprs]-)[\w-]{10,}/g, "secret", "[secret]");
  swap(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "secret", "[secret]");
  swap(/\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}/g, "secret", "[secret]");
  // 주소에 넣은 계정 비밀번호(postgres://user:pass@host).
  swap(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+(@)/gi, "secret", (_all, head, tail) => `${head}[secret]${tail}`);
  swap(assigned[kind], "secret", (_all, head, value) => (PLACEHOLDER.test(value) ? null : `${head}[secret]`));
  swap(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "email", "[email]");
  if (kind === "code") {
    // 코드의 긴 숫자(밀리초 시각, ID)를 개인정보로 잘못 가리지 않게, 구분 기호가 있는 표기만 가린다.
    swap(/\b\d{6}-[1-8]\d{6}\b/g, "rrn", "[rrn]");
    swap(/\b(?:\d{4}[- ]){3}\d{4}\b/g, "card", "[card]");
    swap(/(?:\+82[- ]?|\b0)(?:1[016789]|2|[3-6][1-5]|70)[- ]\d{3,4}[- ]\d{4}\b/g, "phone", "[phone]");
  } else {
    swap(/\b\d{6}-?[1-8]\d{6}\b/g, "rrn", "[rrn]");
    swap(/\b(?:\d{4}[- ]?){3}\d{4}\b/g, "card", "[card]");
    swap(/(?:\+82[- ]?|\b0)(?:1[016789]|2|[3-6][1-5]|70)[- .]?\d{3,4}[- .]?\d{4}\b/g, "phone", "[phone]");
  }
  return { text, counts };
}

/** 가린 글만 필요할 때. */
export const mask = (input: string, kind: MaskKind = "text") => redact(input, kind).text;
