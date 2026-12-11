/** 사람이 읽는 표. 열 너비는 한글을 두 칸으로 센다. */
const width = (text: string) => [...text].reduce((sum, ch) => sum + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/.test(ch) ? 2 : 1), 0);
const pad = (text: string, size: number) => text + " ".repeat(Math.max(0, size - width(text)));

export function table(headers: string[], rows: (string | number | null | undefined)[][]) {
  const cells = rows.map((row) => row.map((cell) => (cell === null || cell === undefined || cell === "" ? "-" : String(cell)).replace(/\s+/g, " ").slice(0, 60)));
  const sizes = headers.map((h, i) => Math.max(width(h), ...cells.map((row) => width(row[i] ?? ""))));
  const line = (row: string[]) => row.map((cell, i) => pad(cell, sizes[i])).join("  ").trimEnd();
  return [line(headers), line(sizes.map((s) => "─".repeat(s))), ...cells.map(line)].join("\n");
}

export const STATUS: Record<string, string> = {
  new: "접수",
  in_progress: "처리 중",
  waiting_for_requester: "답변 대기",
  resolved: "해결",
  closed: "종료",
  received: "접수됨",
  waiting_for_you: "답변 대기",
  todo: "할 일",
  done: "완료",
};
export const label = (code: string | null | undefined) => (code ? (STATUS[code] ?? code) : "-");
