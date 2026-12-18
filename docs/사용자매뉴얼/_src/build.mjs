// unknot 사용자 매뉴얼 페이지 생성기.
// 사용: node docs/사용자매뉴얼/_src/build.mjs
// 강의 목록은 lessons.mjs, 시작·개요 페이지는 pages.mjs 에 있다. 이 파일은 공통 틀만 만든다.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LESSONS } from "./lessons.mjs";
import { indexPage, overviewPage } from "./pages.mjs";
import { launchPage } from "./launch.mjs";
import { pamphletPage } from "./pamphlet.mjs";
import { chapterLabel, esc, layout } from "./helpers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const CHAPTER_GROUPS = [
  ["시작·내 요청", [[1, "로그인·계정"], [2, "요청 등록"], [3, "요청 진행 확인"]]],
  ["운영", [[4, "운영 현황"], [5, "접수함·분류"], [6, "티켓 처리"], [8, "문제 관리·지식 문서"], [12, "리포트"]]],
  ["개발·배포", [[7, "프로젝트·작업"], [11, "릴리스와 배포"]]],
  ["협업·지원 자료", [[13, "답변 템플릿"], [16, "내부 알림 채널"], [17, "DM"]]],
  ["관리·시험", [[9, "사용자·접수 설정"], [10, "운영 설정·점검"], [14, "외부 알림 채널"], [15, "로컬 시험 환경"]]],
];

function chapterNavigation(current) {
  return `<details class="chapter-sidebar">
  <summary>장 목록 <span>${chapterLabel(current)}</span></summary>
  <nav aria-label="장 목록">
    <a class="sidebar-index" href="../index.html#chapters">전체 장 목차</a>
    ${CHAPTER_GROUPS.map(([group, entries]) => `<div class="sidebar-group">
      <h2>${esc(group)}</h2>
      <ul role="list">
      ${entries.map(([no, label]) => {
        const lesson = LESSONS.find((item) => item.no === no);
        return `<li><a href="${lesson.file}"${no === current ? ' aria-current="page"' : ""}><span class="sidebar-number">${chapterLabel(no)}</span><span>${esc(label)}</span></a></li>`;
      }).join("\n      ")}
      </ul>
    </div>`).join("\n    ")}
  </nav>
</details>`;
}

function lessonPage(L, i) {
  const prev = LESSONS[i - 1], next = LESSONS[i + 1];
  const steps = L.steps
    .map(
      (s, n) => `<section class="step" id="s${n + 1}">
<div class="step-head"><span class="step-no">${n + 1}</span><div><h2>${s.title}</h2><p>${s.intro}</p></div></div>
${s.body}
${s.done ? `<p class="done"><span>${s.done}</span></p>` : ""}
</section>`,
    )
    .join("\n");
  const chapter = chapterLabel(L.no);
  const body = `
<header class="lesson-heading">
  <h1><span class="lesson-chapter">${chapter}</span> ${esc(L.title)}</h1>
  <p class="lead">${L.lead}</p>
</header>

<div class="lesson-layout">
${chapterNavigation(L.no)}
<div class="lesson-content">
<div class="badges" role="group" aria-label="읽는 대상과 소요 시간">${L.roles.map((r) => `<span class="badge person">${esc(r)}</span>`).join("")}<span class="badge">걸리는 시간 ${esc(L.time)}</span></div>
<article class="lesson-article" aria-label="${chapter} 본문">
<nav aria-label="이 장의 순서" class="lesson-outline">
  <h2>이 장의 순서</h2>
  <ol class="toc" role="list">${L.steps.map((s, n) => `<li><a href="#s${n + 1}">${n + 1}. ${s.title}</a></li>`).join("")}</ol>
</nav>

<div class="primer">
  <div><h2>먼저 알아 두기</h2>${L.primer}</div>
  <div><h2>이럴 때 읽으세요</h2><ul class="clean">${L.when.map((w) => `<li>${w}</li>`).join("")}</ul>
  <h3>준비할 것</h3><ul class="clean">${L.need.map((w) => `<li>${w}</li>`).join("")}</ul></div>
</div>

${steps}

<h2>자주 하는 실수</h2>
<div class="pairs">${L.pairs
    .map(([bad, good]) => `<div class="pair"><div class="bad"><small>이렇게 하면 곤란해요</small>${bad}</div><div class="good"><small>이렇게 하세요</small>${good}</div></div>`)
    .join("")}</div>

<h2>스스로 확인해 보기</h2>
<p class="muted">아래 질문에 바로 답할 수 있으면 이 장을 이해한 것입니다.</p>
<ul class="checks">${L.checks.map((c) => `<li>${c}</li>`).join("")}</ul>
</article>

<nav class="pager" aria-label="앞뒤 장">${prev ? `<a href="${prev.file}"><small>이전 장</small>${chapterLabel(prev.no)}. ${esc(prev.title)}</a>` : `<a href="../overview.html"><small>이전</small>시스템 개요</a>`}${
    next ? `<a href="${next.file}" style="text-align:right"><small>다음 장</small>${chapterLabel(next.no)}. ${esc(next.title)}</a>` : `<a href="../index.html" style="text-align:right"><small>마지막 장입니다</small>처음 화면으로</a>`
  }</nav>
</div>
</div>`;
  return layout({ title: `${chapter}. ${L.title}`, depth: 1, current: L.nav, body, lesson: true });
}

fs.mkdirSync(path.join(ROOT, "lessons"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "index.html"), indexPage());
fs.writeFileSync(path.join(ROOT, "overview.html"), overviewPage());
fs.writeFileSync(path.join(ROOT, "launch.html"), launchPage());
fs.writeFileSync(path.join(ROOT, "pamphlet.html"), pamphletPage());
LESSONS.forEach((L, i) => fs.writeFileSync(path.join(ROOT, "lessons", L.file), lessonPage(L, i)));
console.log(`index.html, overview.html, launch.html, pamphlet.html, lessons ${LESSONS.length}장을 만들었습니다.`);
