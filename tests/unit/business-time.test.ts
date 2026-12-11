import { describe, expect, it } from "vitest";
import { addBusinessMinutes, businessMinutesBetween, DEFAULT_HOURS, validHours, zonedInstant, type Calendar } from "@/server/services/business-time";

const seoul: Calendar = { timezone: "Asia/Seoul", hours: DEFAULT_HOURS, holidays: new Set(["2026-12-25"]) };
const at = (local: string) => new Date(zonedInstant(local.slice(0, 10), local.slice(11, 16), "Asia/Seoul"));

describe("업무시간 계산", () => {
  it("시간대의 날짜·시각을 UTC로 바꾼다", () => {
    expect(at("2026-12-10 09:00").toISOString()).toBe("2026-12-10T00:00:00.000Z");
    expect(new Date(zonedInstant("2026-07-01", "09:00", "America/New_York")).toISOString()).toBe("2026-07-01T13:00:00.000Z");
  });

  it("영업 종료 직전 접수는 다음 영업일로 넘어간다", () => {
    // 목요일 17:50 + 4시간 → 금요일 12:50
    expect(addBusinessMinutes(seoul, at("2026-12-10 17:50"), 240).toISOString()).toBe(at("2026-12-11 12:50").toISOString());
    // 금요일 17:00 + 2시간 → 월요일 10:00
    expect(addBusinessMinutes(seoul, at("2026-12-11 17:00"), 120).toISOString()).toBe(at("2026-12-14 10:00").toISOString());
  });

  it("휴일과 영업시간 밖은 건너뛴다", () => {
    // 목요일 12/24 17:00 + 2시간 → 12/25 휴일 건너뛰고 12/28(월) 10:00
    expect(addBusinessMinutes(seoul, at("2026-12-24 17:00"), 120).toISOString()).toBe(at("2026-12-28 10:00").toISOString());
    // 새벽 접수는 09:00부터 센다
    expect(addBusinessMinutes(seoul, at("2026-12-10 03:00"), 30).toISOString()).toBe(at("2026-12-10 09:30").toISOString());
  });

  it("두 시각 사이의 업무분을 센다", () => {
    expect(businessMinutesBetween(seoul, at("2026-12-10 17:00"), at("2026-12-11 10:00"))).toBe(120);
    expect(businessMinutesBetween(seoul, at("2026-12-24 17:00"), at("2026-12-28 10:00"))).toBe(120);
    expect(businessMinutesBetween(seoul, at("2026-12-12 10:00"), at("2026-12-13 10:00"))).toBe(0);
    expect(businessMinutesBetween(seoul, at("2026-12-11 10:00"), at("2026-12-10 10:00"))).toBe(0);
  });

  it("영업 구간 형식을 검사한다", () => {
    expect(validHours(DEFAULT_HOURS)).toBe(true);
    expect(validHours([[], [], [], [], [], [], []])).toBe(false);
    expect(validHours([[{ start: "10:00", end: "09:00" }], [], [], [], [], [], []])).toBe(false);
    expect(validHours([[{ start: "09:00", end: "12:00" }, { start: "11:00", end: "13:00" }], [], [], [], [], [], []])).toBe(false);
    expect(validHours([[{ start: "09:00", end: "12:00" }, { start: "13:00", end: "18:00" }], [], [], [], [], [], []])).toBe(true);
  });
});
