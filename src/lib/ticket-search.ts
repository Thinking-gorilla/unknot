import { api, ApiFailure, failureText } from "@/lib/api";

/**
 * 직원 화면에서 다른 티켓을 고를 때 쓰는 찾기(관련 티켓 연결, 문제에 티켓 연결, 수신 메일을 티켓에 붙이기).
 * 번호(TKT-12)나 제목 일부로 찾고, 볼 수 있는 범위에서 최대 10건을 준다.
 * 응답의 칸은 목록 API(API 명세 13.1)와 같다. 고르는 데 쓰는 칸만 형으로 적는다.
 */
export type TicketHit = { id: string; number: string; title: string; status: string };

export async function searchTickets(term: string): Promise<TicketHit[]> {
  const page = await api<{ items: TicketHit[] }>("GET", `/tickets?scope=all&limit=10&query=${encodeURIComponent(term.trim())}`);
  return page.items;
}

/** 찾기 실패를 한 줄로. 검색어가 짧을 때의 안내를 한 곳에서 맞춘다. */
export const ticketSearchError = (failure: unknown) =>
  failure instanceof ApiFailure && failure.fieldCode("query") === "TOO_SHORT" ? "두 글자 이상 입력하세요." : failureText(failure);
