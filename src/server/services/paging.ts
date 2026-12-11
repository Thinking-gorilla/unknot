import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import { fail } from "../http/errors";
import { openCursor, sealCursor } from "../security/keys";

type Mark = { t: string; i: number };

/** 정렬 기준 시각을 마이크로초까지 문자열로 뽑는다. 커서에 그대로 넣어 같은 밀리초의 행을 건너뛰지 않게 한다. */
export const cursorTime = (column: AnyColumn) => sql<string>`${column}::text`;

/** (시각, 순번) 내림차순(또는 오름차순) 목록에서 커서 뒤의 행만 고르는 조건. */
export function afterCursor(secret: string, cursor: string | null, time: AnyColumn, id: AnyColumn, direction: "desc" | "asc" = "desc"): SQL | undefined {
  if (!cursor) return undefined;
  const mark = openCursor<Mark>(secret, cursor);
  if (!mark || typeof mark.t !== "string" || !Number.isInteger(mark.i)) throw fail("INVALID_REQUEST");
  return direction === "desc"
    ? sql`(${time}, ${id}) < (${mark.t}::timestamptz, ${mark.i})`
    : sql`(${time}, ${id}) > (${mark.t}::timestamptz, ${mark.i})`;
}

/** limit + 1 건을 읽어 왔을 때 돌려줄 행과 다음 커서. */
export function pageOf<T extends { cursorTime: string; cursorId: number }>(secret: string, rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  const nextCursor = rows.length > limit && last ? sealCursor(secret, { t: last.cursorTime, i: last.cursorId }) : null;
  return { items, nextCursor };
}

export const iso = (value: Date | null | undefined) => (value ? value.toISOString() : null);
