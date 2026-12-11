import { getApp } from "@/server/app";
import { handleMcp } from "@/server/mcp/server";

// 요청 사이에 상태를 두지 않는 MCP 서버. 서버가 먼저 보내는 알림(GET 스트림)과 세션 종료(DELETE)는 쓰지 않는다.
export const POST = (req: Request) => handleMcp(getApp(), req);

const notAllowed = () => new Response(null, { status: 405, headers: { Allow: "POST" } });
export const GET = notAllowed;
export const DELETE = notAllowed;
