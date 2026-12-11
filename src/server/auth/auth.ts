import { betterAuth } from "better-auth";
import type { Pool } from "pg";
import { hashPassword, PASSWORD_MAX, PASSWORD_MIN, verifyPassword } from "./password";

export const SESSION_MAX_SECONDS = 60 * 60 * 24 * 30;

export type AuthOptions = { pool: Pool; secret: string; appUrl: string };

/**
 * 인증 라이브러리 설정. 우리 라우트가 서버 함수(auth.api)를 부르고, 라이브러리의 HTTP 경로는 열지 않는다.
 * 사용자 행은 우리 코드가 만든다(자가 가입 없음). 테이블과 컬럼은 DB 설계서 A 영역의 이름에 대응시킨다.
 */
export function createAuth({ pool, secret, appUrl }: AuthOptions) {
  const secure = appUrl.startsWith("https://");
  return betterAuth({
    appName: "unknot",
    secret,
    baseURL: appUrl,
    basePath: "/api/v1/auth/internal",
    database: pool,
    logger: { level: "error" },
    rateLimit: { enabled: false },
    trustedOrigins: [new URL(appUrl).origin],
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: PASSWORD_MIN,
      maxPasswordLength: PASSWORD_MAX,
      password: { hash: hashPassword, verify: ({ hash, password }) => verifyPassword(hash, password) },
    },
    // 만료는 가장 긴 값으로 두고 역할별 유휴·최대 한도는 요청마다 우리 코드가 본다.
    session: {
      expiresIn: SESSION_MAX_SECONDS,
      updateAge: 60 * 60 * 24,
      modelName: "user_sessions",
      fields: {
        expiresAt: "expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
        ipAddress: "ip_address",
        userAgent: "user_agent",
        userId: "user_id",
      },
    },
    user: {
      modelName: "users",
      fields: { emailVerified: "email_verified", createdAt: "created_at", updatedAt: "updated_at" },
      // 라이브러리가 쓰지 않는 필수 컬럼. 사용자 행은 우리 코드만 만든다(input: false).
      additionalFields: {
        organizationId: { type: "number", required: true, input: false, fieldName: "organization_id" },
        role: { type: "string", required: true, input: false },
      },
    },
    account: {
      modelName: "user_accounts",
      fields: {
        accountId: "account_id",
        providerId: "provider_id",
        userId: "user_id",
        accessToken: "access_token",
        refreshToken: "refresh_token",
        idToken: "id_token",
        accessTokenExpiresAt: "access_token_expires_at",
        refreshTokenExpiresAt: "refresh_token_expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
    },
    verification: {
      modelName: "auth_verifications",
      fields: { expiresAt: "expires_at", createdAt: "created_at", updatedAt: "updated_at" },
    },
    advanced: {
      database: { generateId: "serial" },
      // useSecureCookies 는 이름 앞에 __Secure- 를 붙인다. __Host- 이름을 쓰려고 끄고 속성을 직접 준다.
      useSecureCookies: false,
      defaultCookieAttributes: { httpOnly: true, secure, sameSite: "lax", path: "/" },
      cookiePrefix: "unknot",
      cookies: {
        session_token: {
          name: secure ? "__Host-unknot_session" : "unknot_session",
          attributes: { httpOnly: true, secure, sameSite: "lax", path: "/" },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
