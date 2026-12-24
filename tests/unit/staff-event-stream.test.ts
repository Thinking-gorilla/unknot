import { describe, expect, it } from "vitest";
import { nextRetryDelay } from "@/lib/staff-event-stream";

describe("staff event stream reconnect delay", () => {
  it("doubles until the ceiling", () => {
    const waits: number[] = [];
    let wait = 3_000;
    for (let attempt = 0; attempt < 7; attempt += 1) {
      waits.push(wait);
      wait = nextRetryDelay(wait);
    }
    expect(waits).toEqual([3_000, 6_000, 12_000, 24_000, 48_000, 60_000, 60_000]);
  });

  it("never goes below the floor", () => {
    expect(nextRetryDelay(0)).toBe(3_000);
  });
});
