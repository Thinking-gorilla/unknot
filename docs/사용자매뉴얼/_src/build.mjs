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
import { layout } from "./helpers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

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
  const heading = L.who
    ? `<p class="eyebrow">${L.no}장 · ${L.who}</p>
<h1>${L.title}</h1>`
    : `<h1>${L.no}장. ${L.title}</h1>`;
  const body = `
${heading}
<p class="lead">${L.lead}</p>
<div class="badges">${L.roles.map((r) => `<span class="badge person">${r}</span>`).join("")}<span class="badge">걸리는 시간 ${L.time}</span></div>

<div class="primer">
  <div class="card"><h2>먼저 알아 두기</h2>${L.primer}</div>
  <div class="card"><h2>이럴 때 읽으세요</h2><ul class="clean">${L.when.map((w) => `<li>${w}</li>`).join("")}</ul>
  <h3>준비할 것</h3><ul class="clean">${L.need.map((w) => `<li>${w}</li>`).join("")}</ul></div>
</div>

<ol class="toc">${L.steps.map((s, n) => `<li><a href="#s${n + 1}">${n + 1}. ${s.title}</a></li>`).join("")}</ol>

${steps}

<h2>자주 하는 실수</h2>
<div class="pairs">${L.pairs
    .map(([bad, good]) => `<div class="pair"><div class="bad"><small>이렇게 하면 곤란해요</small>${bad}</div><div class="good"><small>이렇게 하세요</small>${good}</div></div>`)
    .join("")}</div>

<h2>스스로 확인해 보기</h2>
<p class="muted">아래 질문에 바로 답할 수 있으면 이 장을 이해한 것입니다.</p>
<ul class="checks">${L.checks.map((c) => `<li>${c}</li>`).join("")}</ul>

<nav class="pager" aria-label="앞뒤 장">${prev ? `<a href="${prev.file}"><small>이전 장</small>${prev.no}. ${prev.title}</a>` : `<a href="../overview.html"><small>이전</small>시스템 개요</a>`}${
    next ? `<a href="${next.file}" style="text-align:right"><small>다음 장</small>${next.no}. ${next.title}</a>` : `<a href="../index.html" style="text-align:right"><small>마지막 장입니다</small>처음 화면으로</a>`
  }</nav>`;
  return layout({ title: `${L.no}. ${L.title}`, depth: 1, current: L.nav, body });
}

fs.mkdirSync(path.join(ROOT, "lessons"), { recursive: true });
fs.writeFileSync(path.join(ROOT, "index.html"), indexPage());
fs.writeFileSync(path.join(ROOT, "overview.html"), overviewPage());
fs.writeFileSync(path.join(ROOT, "launch.html"), launchPage());
fs.writeFileSync(path.join(ROOT, "pamphlet.html"), pamphletPage());
LESSONS.forEach((L, i) => fs.writeFileSync(path.join(ROOT, "lessons", L.file), lessonPage(L, i)));
console.log(`index.html, overview.html, launch.html, pamphlet.html, lessons ${LESSONS.length}장을 만들었습니다.`);
