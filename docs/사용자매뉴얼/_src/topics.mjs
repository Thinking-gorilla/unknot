import { LESSONS } from "./lessons.mjs";

export const lessonAudience = (no) => [9, 10, 14].includes(no) ? "admin" : no > 3 ? "staff" : undefined;

// 첫 화면의 역할별 목차와 각 장의 탐색 메뉴에서 같은 안내 이름을 사용한다.
export const TOPIC_GROUPS = [
  ["시작·내 요청", [
    [1, "로그인과 계정 관리"],
    [2, "요청 등록과 자주 묻는 질문"],
    [3, "요청 진행과 해결 확인"],
  ]],
  ["티켓 운영", [
    [4, "운영 현황 확인"],
    [5, "접수함과 티켓 배정"],
    [6, "티켓 답변과 해결"],
    [12, "서비스 리포트 확인"],
  ]],
  ["프로젝트·배포", [
    [7, "프로젝트와 작업 관리"],
    [11, "릴리스와 배포"],
  ]],
  ["협업·지원 자료", [
    [17, "DM으로 대화하기"],
    [16, "내부 알림 채널"],
    [8, "문제 관리와 지식 문서"],
    [13, "답변 템플릿"],
  ]],
  ["관리·설정", [
    [9, "사용자와 접수 설정"],
    [10, "운영 정책과 점검"],
    [14, "외부 알림 채널 설정"],
    [15, "로컬 시험 환경"],
  ]],
].map(([title, entries]) => ({
  title,
  entries: entries.map(([no, label]) => ({
    no,
    label,
    file: LESSONS.find((lesson) => lesson.no === no).file,
  })),
}));
