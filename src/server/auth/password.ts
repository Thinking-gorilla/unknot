import { hash, verify } from "@node-rs/argon2";

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

/** Argon2id(라이브러리 기본값: m=19456, t=2, p=1). */
export const hashPassword = (password: string) => hash(password);

export async function verifyPassword(hashed: string, password: string) {
  try {
    return await verify(hashed, password);
  } catch {
    return false;
  }
}

// 계정이 없을 때도 같은 시간이 걸리게 하려고 검증에 쓰는 해시.
let dummy: Promise<string> | undefined;
export async function burnPasswordCheck(password: string) {
  dummy ??= hashPassword("unknot-dummy-password");
  await verifyPassword(await dummy, password);
}

// 흔한 비밀번호. 길이 규칙(10자)을 통과하는 것만 둔다.
const COMMON = new Set([
  "1234567890", "12345678910", "123456789a", "1q2w3e4r5t", "1q2w3e4r5t6y", "qwertyuiop", "qwerty12345", "qwerty123456",
  "password12", "password123", "password1234", "passw0rd123", "p@ssw0rd123", "iloveyou12", "iloveyou123", "0987654321",
  "1234512345", "1111111111", "0000000000", "abcdefghij", "abcd123456", "abc1234567", "asdfghjkl1", "asdfghjkl;",
  "zxcvbnm123", "letmein123", "welcome123", "welcome1234", "admin12345", "administrator", "changeme123", "qwer1234!@",
  "qwer1234qwer", "1qaz2wsx3edc", "1q2w3e4r!!", "a123456789", "q1w2e3r4t5", "football123", "monkey12345", "dragon12345",
]);

export type PasswordProblem = "TOO_SHORT" | "TOO_LONG" | "WEAK_PASSWORD";

/** 규칙에 맞으면 null. related 는 이메일·이름처럼 비밀번호에 그대로 쓰면 안 되는 값이다. */
export function checkPasswordPolicy(password: string, related: string[] = []): PasswordProblem | null {
  if (password.length < PASSWORD_MIN) return "TOO_SHORT";
  if (password.length > PASSWORD_MAX) return "TOO_LONG";
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) return "WEAK_PASSWORD";
  if (new Set(lower).size <= 3) return "WEAK_PASSWORD";
  for (const value of related) {
    const part = value.toLowerCase().split("@")[0].trim();
    if (part.length >= 4 && lower.includes(part)) return "WEAK_PASSWORD";
  }
  return null;
}
