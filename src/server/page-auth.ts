import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getApp } from "./app";
import { isStaff, resolveSession, type Actor } from "./auth/actor";
import type { Role } from "./db/schema";

/** 화면에 내려 주는 로그인한 사람. id 는 API 가 쓰는 공개 id(담당자·작성자 id 와 같은 값)다. */
export type Viewer = { id: string; name: string; email: string; role: Role; organizationName: string };

export const homeFor = (role: Role) => (isStaff(role) ? "/ops/tickets" : "/portal/tickets");

/**
 * 서버 컴포넌트에서 지금 로그인한 사람을 읽는다. 없으면 null.
 * 한 요청 안에서는 한 번만 읽는다(틀과 화면이 각각 불러도 세션 조회는 한 번).
 */
export const currentActor = cache(async (): Promise<Actor | null> => resolveSession(getApp(), await headers()));

export async function requireActor(): Promise<Actor> {
  const actor = await currentActor();
  if (!actor) redirect("/login");
  return actor;
}

/**
 * 로그인이 필요한 화면의 입구. 세션이 없으면 로그인으로, 역할이 맞지 않으면 자기 홈으로 보낸다.
 * 화면을 숨기는 것은 편의이고, 권한 검사는 API 가 한다.
 */
export async function requireViewer(roles?: Role[]): Promise<Viewer> {
  const actor = await requireActor();
  if (roles && !roles.includes(actor.role)) redirect(homeFor(actor.role));
  return {
    id: actor.userPublicId,
    name: actor.name,
    email: actor.email,
    role: actor.role,
    organizationName: actor.organizationName,
  };
}
