import { runWork } from "./work.js";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { createApi, resolveTicket, type Api, type Fetch } from "./api.js";
import { CliError, EXIT } from "./errors.js";
import { checkServer } from "./server-url.js";
import { JiraError } from "./shared/jira.js";
import { label, table } from "./format.js";
import { loadToken, readConfig, removeToken, saveToken, writeConfig } from "./store.js";

export type Io = {
  out(text: string): void;
  err(text: string): void;
  /** 토큰을 화면에 보이지 않게 묻는다. */
  prompt(question: string): Promise<string>;
  fetch?: Fetch;
};

const HELP = `unknot — unknot 연동 API 명령

  unknot login [--server URL]          토큰을 묻고 확인한 뒤 저장
  unknot logout                        저장한 토큰을 지운다(서버의 토큰은 그대로)
  unknot whoami                        토큰의 계정과 허용 범위

  unknot tickets list [--status S] [--query Q] [--scope mine|company|all] [--assignee me|none] [--open]
  unknot tickets show <티켓>
  unknot tickets create --type T --title 제목 (--body 내용 | --body-file 파일) [--attach 파일 ...]
  unknot tickets note <티켓> <내용>
  unknot tickets draft <티켓> (--body 내용 | --body-file 파일)
  unknot tickets update <티켓> [--type] [--urgency] [--impact] [--team ID|none] [--assignee ID|none]
  unknot tickets start <티켓>
  unknot tickets wait <티켓> --reason 사유
  unknot tickets log-time <티켓> --minutes N --date YYYY-MM-DD --note 설명
  unknot attachments download <첨부ID> [-o 경로]
  unknot queue [--team ID] [--customer ID]
  unknot projects list
  unknot projects repos <프로젝트ID>
  unknot tasks list --project ID [--status S] [--cycle ID|backlog]
  unknot tasks create --project ID --title 제목 [--assignee ID] [--due YYYY-MM-DD] [--cycle ID]
  unknot tasks update <작업ID> [--status S] [--progress N] [--title] [--assignee ID|none] [--due]

  unknot work search [--query JQL]
  unknot work collect --project ID --source URL [--source URL ...] [--title 제목]
  unknot work show ID
  unknot work analyze|edit ID [--provider codex|claude|gemini|ollama|lmstudio] [--model 모델] -- 파일 ...
  unknot work prepare ID --output 폴더
  unknot work commit ID --note 설명 -- 파일 ...
  unknot work verify ID -- 명령 인수 ...
  unknot work publish ID --base 브랜치 [--confirm]
  unknot work review ID --pr 번호
  unknot work qa ID --plan 시나리오.json [--output 폴더]
  unknot work post ID --source URL --entry 기록ID [--confirm]
  unknot work reconcile ID 외부기록ID|not-sent --source URL --entry 기록ID --confirm

공통: --json (API 응답을 그대로), --idempotency-key KEY (등록 명령. 네트워크 오류로 다시 보낼 때 같은 키를 쓴다.
      첨부가 있는 접수는 첨부를 새로 올리므로 같은 키로 다시 보내면 409 다. 그때는 "tickets list"로 접수 여부를 먼저 확인한다)
환경 변수: UNKNOT_SERVER, UNKNOT_TOKEN
종료 코드: 0 성공, 1 요청 오류, 2 인증 실패, 3 요청 한도, 4 네트워크·서버 오류`;

const OPTIONS = {
  source: { type: "string", multiple: true },
  confirm: { type: "boolean" },
  entry: { type: "string" },
  base: { type: "string" },
  pr: { type: "string" },
  plan: { type: "string" },
  provider: { type: "string" },
  model: { type: "string" },
  server: { type: "string" },
  json: { type: "boolean" },
  status: { type: "string" },
  query: { type: "string" },
  scope: { type: "string" },
  assignee: { type: "string" },
  open: { type: "boolean" },
  type: { type: "string" },
  title: { type: "string" },
  body: { type: "string" },
  "body-file": { type: "string" },
  attach: { type: "string", multiple: true },
  urgency: { type: "string" },
  impact: { type: "string" },
  team: { type: "string" },
  customer: { type: "string" },
  reason: { type: "string" },
  minutes: { type: "string" },
  date: { type: "string" },
  note: { type: "string" },
  output: { type: "string", short: "o" },
  project: { type: "string" },
  cycle: { type: "string" },
  due: { type: "string" },
  progress: { type: "string" },
  "idempotency-key": { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

const fail = (message: string) => new CliError(message, EXIT.request);
const need = <T>(value: T | undefined, name: string): T => {
  if (value === undefined || value === "") throw fail(`--${name} 가 필요합니다.`);
  return value;
};
const nullable = (value: string | undefined) => (value === undefined ? undefined : value === "none" ? null : value);

/** 명령 하나를 실행하고 종료 코드를 준다. 토큰은 어떤 출력에도 넣지 않는다. */
export async function run(argv: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    io.err((error as Error).message);
    return EXIT.request;
  }
  const { values: o, positionals } = parsed;
  const [group, action, ...rest] = positionals;
  if (!group || o.help) {
    io.out(HELP);
    return EXIT.ok;
  }
  const address = o.server ?? process.env.UNKNOT_SERVER ?? readConfig().server ?? "";
  const print = (json: unknown, human: () => string) => io.out(o.json ? JSON.stringify(json, null, 2) : human());

  try {
    // 토큰을 보내기 전에 주소를 확인한다. HTTPS가 아니면 이 PC 안의 주소만 받는다(로그인과 그 뒤의 모든 명령).
    if (group === "logout") {
      if (address) removeToken(address.replace(/\/+$/, ""));
      io.out("저장한 토큰을 지웠습니다. 서버의 토큰은 폐기하지 않았습니다. 필요하면 화면에서 폐기하세요.");
      return EXIT.ok;
    }
    const server = address ? checkServer(address) : "";
    if (group === "login") {
      if (!server) throw fail("서버 주소가 필요합니다: unknot login --server https://…");
      const token = (await io.prompt("API 토큰(입력은 보이지 않습니다): ")).trim();
      if (!token) throw fail("토큰을 입력하지 않았습니다.");
      const api = createApi({ server, token, fetch: io.fetch });
      const me = await api.call<{ account?: { name: string; role: string }; token?: { name: string; scopes: string[]; expiresAt: string } }>("GET", "/ticket-options");
      writeConfig({ ...readConfig(), server });
      const where = saveToken(server, token);
      io.out(`${me.body.account?.name ?? "?"}(${me.body.account?.role ?? "?"})로 로그인했습니다. 토큰 「${me.body.token?.name ?? ""}」, 만료 ${me.body.token?.expiresAt ?? "-"}`);
      if (where === "file") io.err("보안 저장소를 쓸 수 없어 토큰을 본인만 읽을 수 있는 설정 파일(권한 600)에 저장했습니다.");
      return EXIT.ok;
    }
    if (!server) throw new CliError("서버 주소가 없습니다. `unknot login --server https://…`로 로그인하세요.", EXIT.auth);
    const token = loadToken(server);
    if (!token) throw new CliError("로그인하지 않았습니다. `unknot login`을 실행하세요.", EXIT.auth);
    const api = createApi({ server, token, fetch: io.fetch });
    if (group === "work") {
      try {
        await runWork(api, action ?? "", rest, o, io.out);
      } catch (error) {
        // work 명령은 git·gh·Jira·AI 도구의 실패를 사유와 함께 낸다. 입력이나 로컬 상태의 문제는 요청 오류(1)다.
        if (error instanceof CliError) throw error;
        const outside = error instanceof TypeError || (error instanceof JiraError && error.status >= 500);
        throw new CliError(((error as Error).message || "work 명령 실패").split("\n")[0].slice(0, 500), outside ? EXIT.server : EXIT.request);
      }
      return EXIT.ok;
    }
    const key = () => o["idempotency-key"] ?? `cli-${randomUUID()}`;

    switch (`${group} ${action ?? ""}`.trim()) {
      case "whoami": {
        const me = await api.call<{ account: { name: string; role: string }; token: { name: string; scopes: string[]; expiresAt: string } }>("GET", "/ticket-options");
        print(me.body, () => `${me.body.account.name} (${me.body.account.role})\n토큰: ${me.body.token.name}\n허용 범위: ${me.body.token.scopes.join(", ")}\n만료: ${me.body.token.expiresAt}`);
        return EXIT.ok;
      }
      case "tickets list": {
        const list = await api.call<{ items: Record<string, never>[]; nextCursor: string | null }>("GET", "/tickets", {
          query: { scope: o.scope, status: o.status, query: o.query, assignee: o.assignee, open: o.open ? "true" : undefined, limit: "50" },
        });
        print(list.body, () =>
          table(
            ["번호", "상태", "우선", "제목", "담당", "변경"],
            list.body.items.map((t: Record<string, never>) => [
              t.number,
              label(t.status),
              (t as { priority?: string }).priority,
              t.title,
              (t as { assignee?: { name: string } | null }).assignee?.name,
              String(t.updatedAt).slice(0, 16).replace("T", " "),
            ]),
          ),
        );
        return EXIT.ok;
      }
      case "tickets show": {
        const id = await resolveTicket(api, need(rest[0], "티켓"));
        const t = (await api.call<TicketView>("GET", "/tickets/{ticketId}", { params: { ticketId: id } })).body;
        print(t, () => showTicket(t));
        return EXIT.ok;
      }
      case "tickets create": {
        const body = o.body ?? (o["body-file"] ? await readFile(o["body-file"], "utf8") : undefined);
        const files = [];
        for (const path of o.attach ?? []) files.push({ uploadId: await upload(api, path) });
        const created = await api.call<TicketView>("POST", "/tickets", {
          body: { type: need(o.type, "type"), title: need(o.title, "title"), body: need(body, "body"), ...(files.length ? { attachments: files } : {}) },
          headers: { "idempotency-key": key() },
        });
        print(created.body, () => `${created.status === 201 ? "접수했습니다" : "같은 키로 이미 접수한 티켓입니다"}: ${created.body.number} ${created.body.title}`);
        return EXIT.ok;
      }
      case "tickets note":
      case "tickets draft": {
        const id = await resolveTicket(api, need(rest[0], "티켓"));
        const text = action === "note" ? rest.slice(1).join(" ") || o.body : (o.body ?? (o["body-file"] ? await readFile(o["body-file"], "utf8") : undefined));
        if (action === "note") {
          const r = await api.call<{ ticket: TicketView }>("POST", "/tickets/{ticketId}/messages", { params: { ticketId: id }, body: { visibility: "internal", body: need(text, "내용") }, headers: { "idempotency-key": key() } });
          print(r.body, () => `내부 메모를 남겼습니다: ${r.body.ticket.number}`);
        } else {
          const r = await api.call<{ id: string }>("POST", "/tickets/{ticketId}/drafts", { params: { ticketId: id }, body: { body: need(text, "body") }, headers: { "idempotency-key": key() } });
          print(r.body, () => `답변 초안을 만들었습니다(${r.body.id}). 담당자가 화면에서 승인해야 고객에게 보입니다.`);
        }
        return EXIT.ok;
      }
      case "tickets update":
      case "tickets start":
      case "tickets wait": {
        const id = await resolveTicket(api, need(rest[0], "티켓"));
        // 먼저 읽어 버전을 얻고 그 값으로 바꾼다. 그 사이에 바뀌었으면 서버가 409 로 거절한다.
        const current = (await api.call<TicketView>("GET", "/tickets/{ticketId}", { params: { ticketId: id } })).body;
        const result =
          action === "update"
            ? await api.call<TicketView>("PATCH", "/tickets/{ticketId}", {
                params: { ticketId: id },
                body: dropUndefined({ expectedVersion: current.version, type: o.type, urgency: o.urgency, impact: o.impact, teamId: nullable(o.team), assigneeId: nullable(o.assignee) }),
              })
            : await api.call<TicketView>("POST", "/tickets/{ticketId}/transitions", {
                params: { ticketId: id },
                body: dropUndefined({ action, expectedVersion: current.version, message: action === "wait" ? need(o.reason, "reason") : undefined }),
              });
        print(result.body, () => showTicket(result.body));
        return EXIT.ok;
      }
      case "tickets log-time": {
        const id = await resolveTicket(api, need(rest[0], "티켓"));
        const minutes = Number(need(o.minutes, "minutes"));
        if (!Number.isInteger(minutes)) throw fail("--minutes 는 정수여야 합니다.");
        const r = await api.call<{ minutes: number; workDate: string }>("POST", "/tickets/{ticketId}/time-entries", {
          params: { ticketId: id },
          body: { workDate: need(o.date, "date"), minutes, note: need(o.note, "note") },
        });
        print(r.body, () => `${r.body.workDate}에 ${r.body.minutes}분을 기록했습니다.`);
        return EXIT.ok;
      }
      case "attachments download": {
        const r = await api.call("GET", "/attachments/{attachmentId}", { params: { attachmentId: need(rest[0], "첨부") }, redirect: "manual" });
        const location = r.headers.get("location");
        if (!location) throw new CliError("내려받기 주소를 받지 못했습니다.", EXIT.server);
        const file = await api.fetch(location);
        if (!file.ok) throw new CliError(`내려받기 실패(HTTP ${file.status})`, EXIT.server);
        // 서버가 준 이름은 파일 이름으로만 쓴다. 경로가 섞여 있어도 현재 폴더 밖에 쓰지 않는다.
        const name = o.output ?? (basename(decodeURIComponent(new URL(location).searchParams.get("download") ?? "")) || rest[0]!);
        await writeFile(name, Buffer.from(await file.arrayBuffer()));
        io.out(`저장했습니다: ${name}`);
        return EXIT.ok;
      }
      case "queue": {
        const r = await api.call<Summary>("GET", "/queue-summary", { query: { team: o.team, customer: o.customer } });
        print(r.body, () => showSummary(r.body));
        return EXIT.ok;
      }
      case "projects list": {
        const r = await api.call<{ items: { name: string; currentCycle: { number: number; stage: string } | null; openTickets: number; openTasks: number; owner: { name: string } | null; id: string }[] }>("GET", "/projects");
        print(r.body, () =>
          table(
            ["프로젝트", "주기", "단계", "미처리 티켓", "남은 작업", "담당", "ID"],
            r.body.items.map((p) => [p.name, p.currentCycle?.number, p.currentCycle?.stage, p.openTickets, p.openTasks, p.owner?.name, p.id]),
          ),
        );
        return EXIT.ok;
      }
      case "projects repos": {
        type Link = {
          label: string;
          repository: { fullName: string };
          owners: { name: string }[];
          isDefault: boolean;
          usable: boolean;
          counts: { pendingTransfers: number };
          lastProduction: { version: string | null; result: string; occurredAt: string } | null;
        };
        const r = await api.call<{ items: Link[] }>("GET", "/projects/{projectId}/repositories", { params: { projectId: need(rest[0], "프로젝트ID") } });
        print(r.body, () =>
          table(
            ["이름표", "저장소", "담당자", "기본", "진행 중 이관", "마지막 운영 배포"],
            r.body.items.map((l) => [
              l.usable ? l.label : `${l.label} (사용 불가)`,
              l.repository.fullName,
              l.owners.map((o) => o.name).join(", "),
              l.isDefault ? "기본" : "",
              l.counts.pendingTransfers,
              l.lastProduction ? `${l.lastProduction.version ?? "-"} ${l.lastProduction.result} ${l.lastProduction.occurredAt.slice(0, 10)}` : "",
            ]),
          ),
        );
        return EXIT.ok;
      }
      case "tasks list": {
        const r = await api.call<{ items: TaskView[]; truncated?: boolean }>("GET", "/projects/{projectId}/tasks", { params: { projectId: need(o.project, "project") }, query: { status: o.status, cycle: o.cycle } });
        print(r.body, () => table(["상태", "진척", "제목", "담당", "마감", "ID"], r.body.items.map((t) => [label(t.status), `${t.progress}%`, t.title, t.assignee?.name, t.dueDate, t.id])));
        if (r.body.truncated) process.stderr.write("작업이 많아 일부만 보입니다. --status 나 --cycle 로 좁히세요.\n");
        return EXIT.ok;
      }
      case "tasks create": {
        const r = await api.call<TaskView>("POST", "/projects/{projectId}/tasks", {
          params: { projectId: need(o.project, "project") },
          body: dropUndefined({ title: need(o.title, "title"), assigneeId: o.assignee, dueDate: o.due, cycleId: o.cycle }),
          headers: { "idempotency-key": key() },
        });
        print(r.body, () => `${r.status === 201 ? "작업을 만들었습니다" : "같은 키로 이미 만든 작업입니다"}: ${r.body.title} (${r.body.id})`);
        return EXIT.ok;
      }
      case "tasks update": {
        const taskId = need(rest[0], "작업");
        const current = (await api.call<TaskView>("GET", "/tasks/{taskId}", { params: { taskId } })).body;
        const r = await api.call<TaskView>("PATCH", "/tasks/{taskId}", {
          params: { taskId },
          body: dropUndefined({
            expectedVersion: current.version,
            status: o.status,
            progress: o.progress === undefined ? undefined : Number(o.progress),
            title: o.title,
            assigneeId: nullable(o.assignee),
            dueDate: o.due,
          }),
        });
        print(r.body, () => `바꿨습니다: ${r.body.title} — ${label(r.body.status)} ${r.body.progress}%`);
        return EXIT.ok;
      }
      default:
        io.err(`알 수 없는 명령입니다: ${positionals.join(" ")}\n\n${HELP}`);
        return EXIT.request;
    }
  } catch (error) {
    if (error instanceof CliError) {
      io.err(error.message);
      if (o.json && error.body) io.out(JSON.stringify(error.body, null, 2));
      // 버전 충돌이면 지금 값을 보여 준다(API 명세 10.4 동시 수정).
      if ((error.body as { error?: { code?: string } })?.error?.code === "VERSION_CONFLICT") io.err("다른 사람이 먼저 바꿨습니다. `unknot tickets show`로 지금 값을 확인하고 다시 실행하세요.");
      return error.exitCode;
    }
    io.err(`예상하지 못한 오류: ${(error as Error).message}`);
    return EXIT.server;
  }
}

const dropUndefined = (value: Record<string, unknown>) => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));

const CONTENT_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", pdf: "application/pdf", txt: "text/plain", log: "text/plain", csv: "text/csv" };

async function upload(api: Api, path: string) {
  const data = await readFile(path);
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const contentType = CONTENT_TYPES[ext];
  if (!contentType) throw fail(`보낼 수 없는 파일 형식입니다: ${basename(path)}`);
  const ticket = await api.call<{ uploadId: string; uploadUrl: string; headers: Record<string, string> }>("POST", "/uploads", { body: { fileName: basename(path), contentType, sizeBytes: data.length } });
  const put = await api.fetch(ticket.body.uploadUrl, { method: "PUT", headers: ticket.body.headers, body: data });
  if (!put.ok) throw new CliError(`파일을 올리지 못했습니다(HTTP ${put.status}): ${basename(path)}`, EXIT.server);
  return ticket.body.uploadId;
}

type TicketView = {
  id: string;
  number: string;
  title: string;
  body: string;
  status: string;
  customerStatus?: string;
  version: number;
  type: string;
  classification?: { urgency: string; impact: string; priority: string };
  team?: { name: string } | null;
  assignee?: { name: string } | null;
  messages?: { visibility: string; purpose: string; body: string; author: { name: string } | null; createdAt: string }[];
};
type TaskView = { id: string; title: string; status: string; progress: number; version: number; assignee: { name: string } | null; dueDate: string | null };
type Summary = { computedAt: string; now: { open: number; unassigned: number; waiting: number }; age: Record<string, number>; today: { created: number; resolved: number }; blocked: { pendingDrafts: number; reopenRequests: number } };

function showTicket(t: TicketView) {
  const lines = [
    `${t.number}  ${t.title}`,
    `상태: ${label(t.status)}  유형: ${t.type}  버전: ${t.version}`,
    ...(t.classification ? [`우선순위: ${t.classification.priority} (긴급도 ${t.classification.urgency}, 영향도 ${t.classification.impact})  팀: ${t.team?.name ?? "-"}  담당: ${t.assignee?.name ?? "-"}`] : []),
    "",
    t.body,
  ];
  for (const m of t.messages ?? []) {
    lines.push("", `── ${m.visibility === "internal" ? "내부 메모" : "답변"} · ${m.author?.name ?? "시스템"} · ${m.createdAt.slice(0, 16).replace("T", " ")}`, m.body);
  }
  return lines.join("\n");
}

function showSummary(s: Summary) {
  return [
    `기준 ${s.computedAt}`,
    table(
      ["항목", "건수"],
      [
        ["미처리", s.now.open],
        ["미배정", s.now.unassigned],
        ["답변 대기", s.now.waiting],
        ["오늘 접수", s.today.created],
        ["오늘 해결", s.today.resolved],
        ["승인 대기 초안", s.blocked.pendingDrafts],
        ["재오픈 요청", s.blocked.reopenRequests],
        ...Object.entries(s.age).map(([k, v]) => [`경과 ${k}`, v]),
      ],
    ),
  ].join("\n");
}
