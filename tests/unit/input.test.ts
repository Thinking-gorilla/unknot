import { describe, expect, it } from "vitest";
import { bodyText, optionalText, text } from "@/server/http/input";

describe("text inputs", () => {
  it("rejects NUL characters that PostgreSQL cannot store", () => {
    for (const schema of [text(20), optionalText(20), bodyText(20)]) {
      expect(schema.safeParse("a\0b").success).toBe(false);
      expect(schema.safeParse("줄\n바꿈").success).toBe(true);
    }
    expect(optionalText(20).parse(" ")).toBeNull();
  });
});
