// 시작 화면(index.html)과 시스템 개요(overview.html).
import { chapterLabel, esc, layout, shot, S } from "./helpers.mjs";
import { LESSONS } from "./lessons.mjs";

const link = (no) => {
  const L = LESSONS.find((x) => x.no === no);
  return `<li><a href="lessons/${L.file}"><i>${chapterLabel(no)}</i><span>${esc(L.title)}</span></a></li>`;
};

const MENU_GROUPS = [
  ["운영", [
    ["운영 현황", "오늘 처리할 티켓과 SLA 확인", 4],
    ["접수함", "새 요청 검토, 배정, 요청자 답변 확인", 5, "s5"],
    ["티켓", "전체 목록 검색과 분류·배정", 5, "s1"],
    ["문제 관리", "반복되는 문제의 원인과 관련 티켓 관리", 8, "s1"],
    ["리포트", "SLA와 부서별 투입시간 확인", 12],
  ]],
  ["개발·배포", [
    ["프로젝트", "작업, 일정, 저장소와 배포 관리", 7],
  ]],
  ["협업", [
    ["DM", "담당자와 개인·그룹 대화", 17],
    ["알림 채널", "팀·프로젝트 알림과 스레드 확인", 16],
  ]],
  ["지원 자료", [
    ["지식 문서", "내부 문서와 공개 FAQ 관리", 8, "s4"],
    ["답변 템플릿", "자주 쓰는 안내 문구 관리", 13],
  ]],
  ["내 요청", [
    ["내 티켓", "요청 진행, 답변과 투입 내역 확인", 3],
    ["요청 등록", "새 요청 접수", 2, "s2"],
    ["자주 묻는 질문", "공개된 답변 찾기", 2, "s4"],
  ]],
  ["관리", [
    ["운영 설정", "사용자, 회사 정책과 연동 관리", 9, "s1"],
    ["운영 점검", "작업 서버 상태와 처리 실패 확인", 10, "s4"],
    ["수신 기록", "들어온 이메일과 처리 결과 확인", 10, "s5"],
    ["변경 이력", "누가 무엇을 변경했는지 확인", 10, "s6"],
  ]],
];

const PROJECT_TABS = [
  ["개요", 7, "s2"], ["타임라인", 7, "s4"], ["칸반 보드", 7, "s3"], ["캘린더", 7, "s4"],
  ["목록", 7, "s5"], ["개발", 7, "s5"], ["릴리즈", 11],
];

const SETTINGS_TABS = [
  ["사용자", 9, "s2"], ["고객사", 9, "s4"], ["요청 양식", 9, "s6"], ["공개 양식", 9, "s7"],
  ["수신 메일함", 9, "s7"], ["프로젝트·위젯", 9, "s7"], ["팀", 9, "s4"], ["기본 배정", 9, "s5"],
  ["영업 캘린더", 10, "s1"], ["고객 SLA 정책", 10, "s2"], ["처리 정책", 10, "s3"],
  ["연동", 9, "s7"], ["알림 채널", 14], ["모니터링 소스", 9, "s7"],
  ["GitHub", 11, "s1"], ["조직", 10, "organization-settings"], ["자동화", 10, "s7"],
];

function lessonHref(number, section) {
  const { file } = LESSONS.find((lesson) => lesson.no === number);
  return `lessons/${file}${section ? `#${section}` : ""}`;
}

function menuDirectory() {
  return `<nav class="menu-directory" aria-label="앱 메뉴별 사용법">
${MENU_GROUPS.map(([group, items]) => `
  <section class="menu-group">
    <h2>${esc(group)}</h2>
    <ul role="list">
    ${items.map(([name, purpose, number, section]) => `<li><a href="${lessonHref(number, section)}"><span class="menu-name">${esc(name)}</span><small>${esc(purpose)}</small><span class="chapter-reference">${chapterLabel(number)}</span></a></li>`).join("\n    ")}
    </ul>
  </section>`).join("\n")}
</nav>`;
}

function tabGuide(title, tabs) {
  return `<details class="tab-guide">
  <summary>${esc(title)}</summary>
  <ul role="list">${tabs.map(([label, no, section]) => `<li><a href="${lessonHref(no, section)}">${esc(label)}<span class="chapter-reference">${chapterLabel(no)}</span></a></li>`).join("")}</ul>
</details>`;
}

function chapterList() {
  return `<section class="chapter-index" id="chapters" aria-labelledby="chapters-heading">
  <h2 id="chapters-heading">전체 장 목차</h2>
  <ol role="list">
    ${LESSONS.map(({ no, file, title, roles }) => `<li><a href="lessons/${file}"><span class="chapter-reference">${chapterLabel(no)}</span><span><strong>${esc(title)}</strong><small>${esc(roles.join(" · "))}</small></span></a></li>`).join("\n    ")}
  </ol>
</section>`;
}

// 요청 한 건이 지나는 다섯 단계. 각 단계 설명은 아래 패널에 실제 화면과 함께 나온다.
const STAGES = [
  {
    id: "receive",
    who: "고객",
    title: "요청 접수",
    sub: "고객이 포털·공개 양식·메일 등으로 요청을 낸다",
    status: S.new,
    img: "portal-new",
    alt: "요청 등록 화면",
    text: `<p>고객이 유형을 고르고 제목과 내용을 적어 <b>접수</b>를 누르면 번호가 붙은 티켓이 생깁니다. 예: <b>TKT-1 주문 내역 화면에서 엑셀 다운로드가 안 됩니다</b>.</p>
<p>기본 배정 규칙이 있으면 이 순간 담당 팀이 자동으로 정해집니다.</p>`,
    go: [2, "요청 등록하기"],
  },
  {
    id: "triage",
    who: "담당자",
    title: "분류·배정",
    sub: "얼마나 급한지 정하고 맡을 사람을 정한다",
    status: S.new,
    img: "ops-classify",
    alt: "분류·배정 상자",
    text: `<p>담당자가 긴급도와 영향도를 고르면 우선순위(P1~P4)가 정해지고, 그에 맞는 SLA 기한이 붙습니다. 담당 팀과 담당자를 정하고 <b>저장</b>합니다.</p>
<p>맡은 사람이 <b>처리 시작</b>을 누르면 다음 단계로 넘어갑니다.</p>`,
    go: [5, "티켓 받아서 분류하고 배정하기"],
  },
  {
    id: "work",
    who: "담당자 ↔ 고객",
    title: "처리·대화",
    sub: "답변을 주고받고 필요한 것을 묻는다",
    status: `${S.prog} ${S.wait}`,
    img: "ops-conversation",
    alt: "대화와 답변 쓰기",
    text: `<p>담당자는 <b>공개 답변</b>으로 요청자와 이야기하고, <b>내부 메모</b>로 동료와 의논합니다. 요청자에게 물을 것이 있으면 <b>답변 요청</b>을 보내 ${S.wait}로 바꿉니다. 요청자가 답하면 다시 ${S.prog}입니다.</p>
<p>개발이 필요하면 <a href="lessons/07-projects.html">프로젝트에 연결하고 하위 작업</a>을 만듭니다. 담당자는 분석·수정·검증 등에 실제로 쓴 시간을 티켓에 기록합니다.</p>`,
    go: [6, "답변하고 해결까지 처리하기"],
  },
  {
    id: "resolve",
    who: "담당자",
    title: "해결 안내",
    sub: "무엇을 고쳤고 어떻게 확인하는지 알린다",
    status: S.res,
    img: "ops-resolve",
    alt: "해결 안내 창",
    text: `<p>담당자가 <b>해결</b>을 누르고 해결 안내를 적어 보냅니다. 반영 버전(예: v2.4.2)을 적으면 요청자 화면과 메일에 함께 보입니다.</p>
<p>이때 티켓은 ${S.res}이고, 끝내는 결정은 요청자에게 넘어갑니다.</p>`,
    go: [6, "답변하고 해결까지 처리하기"],
  },
  {
    id: "confirm",
    who: "고객",
    title: "확인·종료",
    sub: "고객이 직접 확인하고 끝낸다",
    status: S.closed,
    img: "portal-resolved",
    alt: "해결 안내를 받은 고객 화면",
    text: `<p>요청자가 <b>해결됐어요</b>를 누르면 ${S.closed}됩니다. <b>아직 해결되지 않았어요</b>를 누르면 이유가 대화에 남고 티켓이 다시 ${S.prog}이 됩니다.</p>
<p>해결을 확인한 요청자는 만족도를 남길 수 있습니다. 티켓의 처리 및 투입 내역을 보거나 <a href="lessons/03-follow.html#s7">월간 투입 내역</a>에서 여러 티켓을 함께 볼 수 있습니다.</p>`,
    go: [3, "진행 확인하고 해결 확인하기"],
  },
];

export function indexPage() {
  const stages = STAGES.map(
    (s, i) => `<button type="button" class="stage" data-stage="${s.id}" aria-pressed="false"><span class="who">${i + 1}단계 · ${s.who}</span><b>${s.title}</b><span class="s">${s.sub}</span><br><span class="st">${s.status}</span></button>`,
  ).join("");
  const panels = STAGES.map(
    (s, i) => `<div class="detail" data-panel="${s.id}" hidden>${shot(s.img, s.alt, `${i + 1}단계 화면: ${s.alt}`, "", 0)}<div class="card"><p class="eyebrow">${i + 1}단계 · ${s.who}</p><h3>${s.title}</h3>${s.text}<p><a href="lessons/${LESSONS.find((x) => x.no === s.go[0]).file}">자세히: ${s.go[0]}장 ${s.go[1]} →</a></p></div></div>`,
  ).join("");
  const body = `
<h1>메뉴별 사용 안내</h1>
<div class="manual-intro">
  <p class="lead">앱의 왼쪽 메뉴 순서입니다. 하위 메뉴를 누르면 해당 장의 사용법을 엽니다.</p>
  <a href="#chapters">전체 장 목차</a>
</div>
${menuDirectory()}
<p class="menu-note">로그인 역할과 권한에 따라 앱에서 보이는 메뉴가 달라집니다.</p>

<div class="menu-tabs">
  ${tabGuide("개발·배포 → 프로젝트 탭", PROJECT_TABS)}
  ${tabGuide("관리 → 운영 설정 탭", SETTINGS_TABS)}
</div>

<nav class="manual-shortcuts" aria-label="상단 도구 사용법">
  <a href="lessons/01-login.html#s3">로그인·계정과 상단 도구</a>
  <a href="lessons/01-login.html#s5">화면 테마</a>
  <a href="lessons/03-follow.html#s2">내 알림</a>
</nav>

${chapterList()}

<details class="reader-guide" id="workflow">
<summary>요청이 접수부터 종료까지 가는 과정</summary>
<div class="reader-guide-body">
<p class="muted">단계를 누르면 그 단계의 화면과 설명을 볼 수 있습니다.</p>
<div class="flow"><svg aria-hidden="true"></svg><div class="flow-grid">${stages}</div></div>
<div class="branch" role="group" aria-label="갈림길">
  <span>5 → 3 되돌아가기: 고객이 ‘아직 해결되지 않았어요’를 누르면 다시 처리 중</span>
  <span>3단계에서 갈라짐: 개발이 필요하면 <a href="lessons/07-projects.html">프로젝트</a>로</span>
  <span>3단계에서 갈라짐: 같은 장애가 되풀이되면 <a href="lessons/08-problems-knowledge.html">문제 관리</a>로</span>
</div>
${panels}

</div>
</details>

<details class="reader-guide">
<summary>역할별로 읽는 순서</summary>
<div class="reader-guide-body">
<p>처음 사용하는 경우 <a href="overview.html">시스템 개요</a>에서 티켓, 상태, SLA를 살펴보세요. 화면을 누르면 캡처를 확대할 수 있습니다.</p>
<div class="roles">
  <div class="role"><h3>고객 · 직원 요청자</h3><p>요청을 내고, 진행을 확인하고, 해결됐는지 알려 줍니다. 고객사 관리자는 같은 회사의 티켓을 모두 봅니다.</p><ol>${[1, 2, 3].map(link).join("")}</ol></div>
  <div class="role"><h3>담당자</h3><p>들어온 티켓을 분류하고 맡아서 답변하고 해결합니다. 개발이 필요하면 프로젝트로 관리합니다.</p><ol>${[1, 4, 5, 6, 7, 8, 11, 12, 13, 16, 17].map(link).join("")}</ol></div>
  <div class="role"><h3>관리자</h3><p>사람을 초대하고 팀, 배정 규칙, 시간 기준과 정책을 정합니다. 담당자 장도 함께 읽으세요. 처음 도입한다면 <a href="launch.html">도입하고 활용하기</a>부터 보세요.</p><ol>${[1, 9, 10, 14, 15].map(link).join("")}</ol></div>
</div>

</div>
</details>`;
  return layout({ title: "메뉴별 사용 안내", depth: 0, current: "index", body });
}

export function overviewPage() {
  const term = (t, d) => `<div class="term"><b>${t}</b><span>${d}</span></div>`;
  const body = `
<p class="eyebrow">처음 읽기</p>
<h1>unknot 시스템 개요</h1>
<p class="lead">세부 사용법을 보기 전에, unknot 이 무엇이고 누가 어떻게 쓰는지 큰 그림을 잡는 페이지입니다. 5분이면 읽습니다.</p>

<div class="primer">
  <div class="card"><h2>한 줄로 말하면</h2><p class="model">고객의 요청 한 건이 <span class="hl">티켓 한 장</span>이 되어, 접수부터 종료까지 담당자 사이를 움직이며 모든 대화와 기록을 한곳에 남기는 시스템입니다.</p></div>
  <div class="card"><h2>일상에 빗대면</h2><p>병원 접수와 비슷합니다. 접수하면 번호표(티켓 번호)를 받고, 증상에 따라 급한 순서(우선순위)가 정해지고, 맞는 진료과(팀)와 의사(담당자)에게 갑니다. 진료 기록(대화·진행 내역)은 번호로 언제든 다시 볼 수 있습니다.</p></div>
</div>

<h2>누가 쓰나요</h2>
<div class="grid g3">
  <div class="card"><h3 style="margin-top:0">고객 · 고객사 관리자</h3><p>우리 서비스를 쓰는 회사의 사람입니다. 문제를 알리고 해결을 확인합니다. 고객사 관리자는 같은 회사의 티켓을 모두 봅니다.</p></div>
  <div class="card"><h3 style="margin-top:0">직원 요청자</h3><p>회사 안 직원입니다. 계정 발급이나 장비 요청처럼 사내 요청을 냅니다. 화면은 고객과 같습니다.</p></div>
  <div class="card"><h3 style="margin-top:0">담당자</h3><p>티켓을 처리하는 사람입니다. 분류하고, 답하고, 해결합니다. 맡은 고객사 범위의 티켓을 봅니다.</p></div>
  <div class="card"><h3 style="margin-top:0">관리자</h3><p>담당자 일에 더해 사람, 팀, 배정 규칙, 시간 기준, 정책을 정합니다.</p></div>
</div>

<h2>큰 그림</h2>
<p class="muted">왼쪽에서 들어온 요청이 가운데 티켓이 되고, 담당자는 오른쪽 도구로 처리합니다. 관리자는 맨 오른쪽 설정으로 규칙을 정합니다.</p>
<div class="diagram">
  <div class="col"><small>들어오는 길</small>
    <div class="box"><b>고객 포털</b>로그인해서 요청 등록</div>
    <div class="box"><b>공개 양식 · 웹사이트 문의 창</b>로그인 없이 회사별 주소로</div>
    <div class="box"><b>메일</b>수신 메일함으로 보낸 메일</div>
    <div class="box"><b>연동</b>외부 시스템(API), 모니터링 경보</div>
  </div>
  <div class="col"><small>한곳에 모임</small>
    <div class="box key"><b>티켓</b>번호 · 상태 · 우선순위 · 담당 팀과 담당자 · 대화 · 진행 내역 · SLA 기한</div>
    <div class="box"><b>알림</b>상태가 바뀌거나 답이 달리면 화면과 메일로</div>
  </div>
  <div class="col"><small>담당자의 도구</small>
    <div class="box"><b>운영 현황</b>오늘 쌓인 일을 숫자로</div>
    <div class="box"><b>티켓 목록</b>거르고 배정하고 처리</div>
    <div class="box"><b>프로젝트</b>개발이 필요한 요청을 작업으로</div>
    <div class="box"><b>문제 관리 · 지식 문서</b>되풀이되는 장애와 자주 묻는 질문</div>
  </div>
  <div class="col"><small>관리자의 설정</small>
    <div class="box"><b>사람 · 고객사 · 팀</b>누가 무엇을 보는지</div>
    <div class="box"><b>기본 배정 · 요청 양식</b>새 티켓이 어디로 가는지</div>
    <div class="box"><b>영업 캘린더 · SLA · 정책</b>시간을 어떻게 세는지</div>
    <div class="box"><b>운영 점검 · 변경 이력</b>잘 도는지, 누가 바꿨는지</div>
  </div>
</div>

<h2>티켓의 다섯 가지 상태</h2>
<p>티켓은 대부분 아래 순서로 움직입니다. 상태 이름과 색은 모든 화면에서 같습니다.</p>
<div class="lifecycle">${S.new}<span class="arrow">→</span>${S.prog}<span class="arrow">⇄</span>${S.wait}<span class="arrow">→</span>${S.res}<span class="arrow">→</span>${S.closed}</div>
<table class="simple"><thead><tr><th>상태</th><th>뜻</th><th>다음으로 넘기는 사람</th></tr></thead><tbody>
<tr><td>${S.new}</td><td>요청이 들어왔고 아직 아무도 손대지 않았습니다.</td><td>담당자가 <b>처리 시작</b></td></tr>
<tr><td>${S.prog}</td><td>담당자가 맡아서 일하는 중입니다.</td><td>담당자가 <b>답변 요청</b> 또는 <b>해결</b></td></tr>
<tr><td>${S.wait}</td><td>담당자가 요청자에게 물어보고 답을 기다립니다. SLA 시간은 보통 멈춥니다(SLA 정책 설정에 따름).</td><td>요청자가 답하면 자동으로 처리 중. 정해진 기간(기본 14일) 동안 답이 없으면 자동 종료</td></tr>
<tr><td>${S.res}</td><td>담당자가 해결했다고 알렸고 요청자의 확인을 기다립니다. 회사가 정하면 확인이 없을 때 자동 종료됩니다.</td><td>요청자가 <b>해결됐어요</b> 또는 <b>아직 해결되지 않았어요</b></td></tr>
<tr><td>${S.closed}</td><td>끝났습니다.</td><td>종료 뒤 일정 기간(기본 14일) 안에 요청자가 답을 남기면 ‘재오픈 요청’이 되어 담당자가 다시 열 수 있습니다.</td></tr></tbody></table>
<p class="muted">예외: 고치지 않고 마무리하는 <b>처분</b>(중복, 재현 불가, 요청자 철회 등)을 고르면 처리 중이나 답변 대기에서 바로 ${S.res} 또는 ${S.closed}로 갑니다(6장).</p>

<h2>꼭 알아야 할 낱말</h2>
<div class="terms">
  ${term("티켓", "요청 한 건을 담는 카드. TKT-1처럼 번호가 붙습니다.")}
  ${term("유형", "요청의 종류. 장애 신고, 버그 신고, 서비스 요청, 개선 제안. 서비스 요청은 다시 요청 종류(예: 일반 문의)로 나뉩니다.")}
  ${term("우선순위 (P1~P4)", "얼마나 먼저 처리할지. 긴급도와 영향도를 고르면 자동으로 정해집니다. P1 긴급이 가장 먼저입니다.")}
  ${term("SLA", "Service Level Agreement, 고객과 약속한 시간. 우선순위별로 첫 응답과 해결까지의 업무시간을 정합니다.")}
  ${term("OLA", "Operational Level Agreement, 팀 안의 목표 시간. 티켓을 받은 팀이 얼마 안에 넘기거나 끝낼지 정한 내부 약속입니다.")}
  ${term("영업시간", "SLA 시간이 흐르는 때. 회사가 영업 캘린더로 정합니다. 예: 월~금 09:00~18:00이면 밤, 주말, 휴일에는 시간이 줄지 않습니다.")}
  ${term("참여자", "요청자 말고도 티켓을 함께 보고 알림을 받는 사람. 티켓 화면에서 동료를 넣습니다.")}
  ${term("이관", "개발이 필요한 티켓을 개발팀의 GitHub 이슈로 넘기는 일. 프로젝트에 저장소가 연결된 경우에만 씁니다.")}
  ${term("공개 답변 · 내부 메모", "공개 답변은 요청자가 보고 메일도 받습니다. 내부 메모는 직원만 봅니다.")}
  ${term("배정", "티켓을 맡을 팀과 담당자를 정하는 일. 기본 배정 규칙으로 자동으로 정할 수도 있습니다.")}
  ${term("처분", "고치지 않고 마무리하는 일. 중복, 재현 불가, 요청자 철회 같은 이유를 고릅니다.")}
  ${term("프로젝트 · 주기 · 작업", "개발이 필요한 일을 묶는 상자(프로젝트), 한 번에 내보내는 묶음(주기), 실제 할 일(작업).")}
  ${term("릴리스 계획 · 배포 기록", "선택한 PR과 노트, QA를 적는 계획과 GitHub에서 실제로 배포한 결과. 여러 저장소의 계획은 릴리스 그룹에서 함께 봅니다.")}
  ${term("서비스 리포트", "선택한 기간의 접수·해결 건수와 처리 시간, SLA 준수율을 보여 주는 화면.")}
  ${term("실제 투입 시간", "담당자가 일한 시간으로 기록한 분의 합계. 두 사람이 각각 30분씩 작업하면 1시간입니다.")}
  ${term("경과 시간", "접수부터 조회·해결·종료 시각까지 달력으로 센 시간. 밤, 주말, 답변을 기다린 시간도 포함됩니다.")}
  ${term("월간 투입 리포트", "조회 월에 일한 시간과 접수·해결 건수를 티켓별로 확인하는 화면. 시간은 작업일을 기준으로 셉니다.")}
  ${term("문제", "같은 장애가 되풀이될 때 근본 원인을 찾기 위해 여러 티켓을 묶는 것.")}
  ${term("지식 문서", "공개 FAQ(고객이 봄)와 내부 문서(직원만 봄). 자주 묻는 질문의 답을 남깁니다.")}
</div>

<h2>처음 쓰는 사람이 자주 헷갈리는 것</h2>
<div class="pairs">
  <div class="pair"><div class="bad"><small>오해</small>${S.res}이면 일이 끝난 것이다.</div><div class="good"><small>실제</small>${S.res}은 ‘담당자는 고쳤다고 생각한다’는 뜻입니다. 요청자가 확인해야 ${S.closed}입니다.</div></div>
  <div class="pair"><div class="bad"><small>오해</small>내부 메모도 고객에게 메일로 간다.</div><div class="good"><small>실제</small>내부 메모는 직원만 봅니다. 고객에게는 화면에도 메일에도 나가지 않습니다.</div></div>
  <div class="pair"><div class="bad"><small>오해</small>SLA 기한은 24시간 계속 줄어든다.</div><div class="good"><small>실제</small>영업시간에만 줄고, ${S.wait} 동안에는 보통 멈춥니다(SLA 정책 설정에 따름).</div></div>
  <div class="pair"><div class="bad"><small>오해</small>우선순위는 고객이 정한다.</div><div class="good"><small>실제</small>고객은 내용만 적고, 담당자가 긴급도와 영향도로 정합니다.</div></div>
</div>

<h2>한눈에 보는 실제 화면</h2>
<p class="muted">고객이 로그인하면 처음 보는 화면과, 담당자가 하루를 시작할 때 보는 화면입니다. 자세한 설명은 각 장에 있습니다.</p>
<div class="pair-shots">${shot("portal-home", "고객 지원 첫 화면", "고객: 고객 지원 첫 화면 (2장)", "", 0)}${shot("ops-dashboard", "운영 현황", "담당자: 운영 현황 (4장)", "", 0)}</div>

<h2>스스로 확인해 보기</h2>
<ul class="checks">
  <li>고객이 요청을 내는 길 세 가지(포털, 공개 양식, 메일)는 각각 어떤 사람에게 맞나요?</li>
  <li>${S.wait}와 ${S.res}은 각각 누구의 행동을 기다리나요?</li>
  <li>공개 답변과 내부 메모 중 고객에게 메일이 가는 것은 무엇인가요?</li>
  <li>금요일 저녁에 접수된 P2 티켓의 SLA 시간은 주말에도 줄어드나요?</li>
</ul>

<nav class="pager" aria-label="다음"><a href="index.html"><small>처음으로</small>처음 화면</a><a href="lessons/01-login.html" style="text-align:right"><small>다음</small>1. 로그인하고 내 계정 관리하기</a></nav>`;
  return layout({ title: "시스템 개요", depth: 0, current: "overview", body });
}
