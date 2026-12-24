import type { BusinessHours } from "../db/schema";

/**
 * 업무시간 계산(코드·상태 정의서 14.1). 캘린더 시간대의 요일별 영업 구간과 휴일로 계산한다.
 * 외부 라이브러리 없이 Intl 로 시간대를 다룬다.
 */
export type Calendar = { timezone: string; hours: BusinessHours; holidays: Set<string> };

const MINUTE = 60_000;
const DAY = 86_400_000;
/** 계산이 끝나지 않는 설정(영업 구간이 없는 캘린더)을 막는 한계. */
const MAX_DAYS = 3 * 366;

export const DEFAULT_HOURS: BusinessHours = [0, 1, 2, 3, 4].map(() => [{ start: "09:00", end: "18:00" }]).concat([[], []]);

const formatters = new Map<string, Intl.DateTimeFormat>();
function parts(instant: number, timezone: string) {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatters.set(timezone, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(instant)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), min: Number(p.minute), s: Number(p.second) };
}

/** 그 순간의 시간대 오프셋(ms). */
function offsetAt(instant: number, timezone: string) {
  const p = parts(instant, timezone);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(instant / 1000) * 1000;
}

/** 시간대의 날짜·시각을 UTC 순간으로. */
export function zonedInstant(date: string, time: string, timezone: string) {
  const [y, m, d] = date.split("-").map(Number);
  const [h, min] = time.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, h, min);
  let instant = guess - offsetAt(guess, timezone);
  instant = guess - offsetAt(instant, timezone);
  return instant;
}

/** 순간의 시간대 날짜(YYYY-MM-DD). */
export function localDateOf(instant: number, timezone: string) {
  const p = parts(instant, timezone);
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

const nextDate = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
/** 월=0 … 일=6 */
const weekdayOf = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;

/** date 의 영업 구간(UTC 순간). 휴일이면 빈 목록. */
function windowsOn(cal: Calendar, date: string) {
  if (cal.holidays.has(date)) return [];
  return (cal.hours[weekdayOf(date)] ?? []).map((w) => [zonedInstant(date, w.start, cal.timezone), zonedInstant(date, w.end, cal.timezone)] as const);
}

/** 한계 안에서 업무분을 다 채우지 못했을 때. 캘린더의 영업 구간이 목표에 비해 너무 적다. */
export class BusinessTimeRangeError extends Error {
  constructor() {
    super("영업 구간이 없는 캘린더입니다.");
    this.name = "BusinessTimeRangeError";
  }
}

/** from 부터 업무분 minutes 뒤의 시각. maxDays 일 안에 채우지 못하면 null. */
function advance(cal: Calendar, from: Date, minutes: number, maxDays: number): Date | null {
  let remaining = minutes * MINUTE;
  let date = localDateOf(from.getTime() - DAY, cal.timezone);
  for (let i = 0; i < maxDays; i++, date = nextDate(date)) {
    for (const [start, end] of windowsOn(cal, date)) {
      const begin = Math.max(start, from.getTime());
      if (begin >= end) continue;
      if (remaining <= end - begin) return new Date(begin + remaining);
      remaining -= end - begin;
    }
  }
  return null;
}

/** from 부터 업무분 minutes 뒤의 시각. 한계(약 3년) 안에 닿지 못하면 BusinessTimeRangeError. */
export function addBusinessMinutes(cal: Calendar, from: Date, minutes: number): Date {
  const result = advance(cal, from, minutes, MAX_DAYS);
  if (!result) throw new BusinessTimeRangeError();
  return result;
}

/**
 * 기한 계산용. 한계 안에 닿지 못하면 던지지 않고 한계 시각(약 3년 뒤)을 준다.
 * 정책 저장 때 목표가 캘린더에 맞는지 먼저 막지만(fitsCalendar), 그 뒤에 멈춘 시간이 쌓이거나 휴일이 늘어도
 * 접수와 상태 변경이 기한 계산 때문에 실패하면 안 된다(코드·상태 정의서 14.1).
 */
export function addBusinessMinutesCapped(cal: Calendar, from: Date, minutes: number): Date {
  return advance(cal, from, minutes, MAX_DAYS) ?? new Date(from.getTime() + MAX_DAYS * DAY);
}

/** 정책 목표가 닿아야 하는 기간(일). 멈춘 시간이 더해질 여유를 남기려고 계산 한계보다 짧게 잡는다. */
export const TARGET_HORIZON_DAYS = 366;

/** 목표 업무분을 이 캘린더로 from 부터 TARGET_HORIZON_DAYS 일 안에 채울 수 있는지. 정책·캘린더를 저장할 때 확인한다. */
export function fitsCalendar(cal: Calendar, from: Date, minutes: number) {
  return advance(cal, from, minutes, TARGET_HORIZON_DAYS) !== null;
}

/** from 과 to 사이의 업무분(내림). to 가 앞이면 0. */
export function businessMinutesBetween(cal: Calendar, from: Date, to: Date): number {
  if (to <= from) return 0;
  let total = 0;
  let date = localDateOf(from.getTime() - DAY, cal.timezone);
  const last = localDateOf(to.getTime() + DAY, cal.timezone);
  for (let i = 0; i < MAX_DAYS && date <= last; i++, date = nextDate(date)) {
    for (const [start, end] of windowsOn(cal, date)) {
      const a = Math.max(start, from.getTime());
      const b = Math.min(end, to.getTime());
      if (b > a) total += b - a;
    }
  }
  return Math.floor(total / MINUTE);
}

/** 영업 구간 형식 검사: 7일, HH:MM, 시작 < 끝, 겹치지 않음, 하루 4구간 이하. 하루 이상 영업해야 한다. */
export function validHours(hours: BusinessHours) {
  if (!Array.isArray(hours) || hours.length !== 7) return false;
  const re = /^([01]\d|2[0-3]):[0-5]\d$|^24:00$/;
  let any = false;
  for (const day of hours) {
    if (!Array.isArray(day) || day.length > 4) return false;
    const sorted = [...day].sort((a, b) => a.start.localeCompare(b.start));
    for (let i = 0; i < sorted.length; i++) {
      const w = sorted[i];
      if (!re.test(w.start) || !re.test(w.end) || w.start >= w.end) return false;
      if (i > 0 && sorted[i - 1].end > w.start) return false;
      any = true;
    }
  }
  return any;
}

export function validTimezone(timezone: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}
