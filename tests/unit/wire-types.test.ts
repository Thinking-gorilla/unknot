import { describe, expect, it } from "vitest";
import type { ProjectDevelopment, ProjectTickets } from "@/lib/project-workspace";
import type { WorkReport } from "@/lib/work-report";
import type { ProjectDevelopment as ServerProjectDevelopment, ProjectTickets as ServerProjectTickets } from "@/server/services/project-workspace";
import type { WorkReport as ServerWorkReport } from "@/server/services/work-reports";

// 화면은 src/lib 에 적어 둔 응답 모양을 쓰고 서버 모듈을 가져오지 않는다(eslint.config.mjs).
// 대신 서버가 실제로 돌려주는 값이 그 모양에 들어맞는지 여기서 타입으로 확인한다.
// 서버 응답이 바뀌어 화면이 읽는 칸이 없어지거나 형이 달라지면 `pnpm typecheck` 가 이 파일에서 실패한다.
type Assert<T extends true> = T;
type Fits<Server, Client> = [Server] extends [Client] ? true : false;

export type Checks = [
  Assert<Fits<ServerProjectTickets, ProjectTickets>>,
  Assert<Fits<ServerProjectDevelopment, ProjectDevelopment>>,
  Assert<Fits<ServerWorkReport, WorkReport>>,
];

describe("wire types", () => {
  it("are checked by the compiler", () => {
    expect(true).toBe(true);
  });
});
