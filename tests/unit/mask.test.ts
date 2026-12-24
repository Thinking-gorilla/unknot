import { describe, expect, it } from "vitest";
import { mask, redact } from "../../packages/cli/src/shared/mask";
import { redact as serverRedact } from "@/server/integrations/ai";

describe("가림", () => {
  it("서버와 CLI가 같은 함수를 쓴다", () => {
    expect(serverRedact).toBe(redact);
  });

  it("글에서는 개인정보와 비밀값을 가리고 건수를 센다", () => {
    const { text, counts } = redact([
      "문의 kim@example.com, 010-1234-5678, 주민 900101-1234567, 카드 4111 1111 1111 1111",
      "Authorization: Bearer abcdefgh12345678",
      "DB_PASSWORD=hunter2 client_secret: 's3cr3t value' accessToken = \"tok\"",
      "토큰 unk_abcdefghijklmnop ghp_abcdefghijklmnopqrst github_pat_11ABCDEFG0123456789 sk-ant-api03-abcdefghij xoxb-123456789012-abcdef",
      "AKIAIOSFODNN7EXAMPLE eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N",
      "postgres://unknot:pa55word@db.internal:5432/unknot",
    ].join("\n"));
    expect(text).not.toMatch(/kim@|1234-5678|1234567|4111|abcdefgh1|hunter2|s3cr3t|"tok"|unk_a|ghp_|github_pat|sk-ant|xoxb|AKIA|eyJ|pa55word/);
    expect(text).toContain("Bearer [secret]");
    expect(text).toContain("postgres://unknot:[secret]@db.internal:5432/unknot");
    expect(counts).toEqual({ email: 1, phone: 1, rrn: 1, card: 1, secret: 12 });
    // 이미 가린 글을 다시 가려도 달라지지 않는다.
    expect(redact(text).text).toBe(text);
  });

  it("키워드가 들어간 다른 낱말이나 값이 없는 글은 건드리지 않는다", () => {
    const text = "max_tokens: 3000, 비서(secretary): 김 대리, 토큰을 다시 발급했습니다. password 를 바꾸세요";
    expect(mask(text)).toBe(text);
  });

  it("코드에서는 따옴표로 묶은 값과 토큰만 가리고, 식과 긴 숫자와 줄 수는 그대로 둔다", () => {
    const source = [
      "const token: string = read(req);",
      "const createdAt = 1734998400000; // 밀리초",
      "const id = 4111111111111111n;",
      ".sk-loading-spinner-wrap { color: red }",
      'const headers = { "x-api-key": "live-1234" };',
      "const password = 'hunter2';",
      "const key = `-----BEGIN RSA PRIVATE KEY-----",
      "MIIEpAIBAAKCAQEA",
      "-----END RSA PRIVATE KEY-----`;",
      'fetch("https://api.example.com", { headers: { authorization: "Bearer abcdefgh12345678" } });',
      'const owner = "kim@example.com"; // 010-1234-5678',
      "const gh = 'ghp_abcdefghijklmnopqrst0123';",
    ].join("\n");
    const { text, counts } = redact(source, "code");
    const lines = text.split("\n");
    expect(lines).toHaveLength(source.split("\n").length);
    expect(lines.slice(0, 4)).toEqual(source.split("\n").slice(0, 4));
    expect(lines[4]).toBe('const headers = { "x-api-key": [secret] };');
    expect(lines[5]).toBe("const password = [secret];");
    expect(lines.slice(6, 9)).toEqual(["const key = `[secret]", "", "`;"]);
    expect(text).not.toMatch(/live-1234|hunter2|MIIE|abcdefgh1|kim@|1234-5678|ghp_/);
    expect(counts).toMatchObject({ email: 1, phone: 1, rrn: 0, card: 0 });
  });
});
