import { describe, expect, it } from "vitest";
import { safeNextPath } from "@/lib/safe-next";

const origin = "https://desk.example.com";

describe("safeNextPath", () => {
  it("keeps same-site paths with query and hash", () => {
    expect(safeNextPath("/ops/tickets", origin)).toBe("/ops/tickets");
    expect(safeNextPath("/ops/tickets?view=mine&page=2", origin)).toBe("/ops/tickets?view=mine&page=2");
    expect(safeNextPath("/ops/projects/p1#tasks", origin)).toBe("/ops/projects/p1#tasks");
    expect(safeNextPath("/", origin)).toBe("/");
  });

  it("rejects missing and non-path values", () => {
    expect(safeNextPath(null, origin)).toBeNull();
    expect(safeNextPath(undefined, origin)).toBeNull();
    expect(safeNextPath("", origin)).toBeNull();
    expect(safeNextPath("ops/tickets", origin)).toBeNull();
    expect(safeNextPath("https://evil.example/", origin)).toBeNull();
    expect(safeNextPath("javascript:alert(1)", origin)).toBeNull();
  });

  it("rejects values a browser reads as another origin", () => {
    expect(safeNextPath("//evil.example", origin)).toBeNull();
    expect(safeNextPath("/\\evil.example", origin)).toBeNull();
    expect(safeNextPath("/\\/evil.example", origin)).toBeNull();
    expect(safeNextPath("/\t/evil.example", origin)).toBeNull();
    expect(safeNextPath("/\n/evil.example", origin)).toBeNull();
    expect(safeNextPath("/\r\\evil.example", origin)).toBeNull();
    expect(safeNextPath("///evil.example", origin)).toBeNull();
  });

  it("keeps encoded control characters inside the path", () => {
    expect(safeNextPath("/%09/evil.example", origin)).toBe("/%09/evil.example");
    expect(safeNextPath("/%5Cevil.example", origin)).toBe("/%5Cevil.example");
  });

  it("normalises dot segments instead of trusting the text", () => {
    expect(safeNextPath("/ops/../portal/tickets", origin)).toBe("/portal/tickets");
  });

  it("does not send people to API addresses", () => {
    expect(safeNextPath("/api/v1/auth/logout", origin)).toBeNull();
    expect(safeNextPath("/ops/../api/v1/tickets", origin)).toBeNull();
    expect(safeNextPath("/apiary", origin)).toBe("/apiary");
  });
});
