"use client";

import { Button, FilterableMultiSelect, InlineNotification, Link, PasswordInput, SkeletonText, Stack, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextArea, TextInput } from "@carbon/react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Modal } from "@/components/app-modal";
import { LoadError } from "@/components/list-state";
import { api, ApiFailure, dateTime, failureText, fieldText } from "@/lib/api";
import { githubRegistrationUrl, type AgentToolView, type CheckError, type JiraProjectView, type ServiceName, type ServicesView, type ServiceView } from "@/lib/services";
import { Empty, useAction, type Guard } from "./settings-kit";

// ── 외부 서비스 연결 (API 명세 26장, 화면 설계 20장) ─────────────

const SERVICES: Record<ServiceName, { name: string; use: string }> = {
  github: { name: "GitHub", use: "티켓 이관, 이슈·PR·배포 진행" },
  jira: { name: "Jira", use: "AI 도구와 CLI의 이슈 조회·작업 묶기·공수 게시" },
  anthropic: { name: "Claude API", use: "티켓 분류 추천, 코드 분석" },
};
const CHECK_TEXT: Record<CheckError, string> = {
  rejected: "서비스가 인증 정보를 받지 않습니다. 새로 발급해 변경해 주세요.",
  model: "이 키로 쓸 수 없는 모델입니다.",
  unreachable: "서비스가 응답하지 않습니다. 잠시 뒤 다시 확인해 주세요.",
  unreadable: "저장한 값을 열 수 없습니다. 서버의 AUTH_SECRET이 바뀌었는지 확인하고 다시 연결해 주세요.",
};
const TOOLS: Record<AgentToolView["tools"][number]["provider"], { name: string; login?: string }> = {
  codex: { name: "Codex", login: "codex login" },
  claude: { name: "Claude Code", login: "claude auth login" },
  gemini: { name: "Gemini CLI" },
  ollama: { name: "Ollama" },
  lmstudio: { name: "LM Studio" },
};
const ERROR_TEXT: Record<string, Record<string, string>> = {
  site: { INVALID_FORMAT: "https://회사이름.atlassian.net 형식으로 입력해 주세요." },
  privateKey: { INVALID_FORMAT: "내려받은 .pem 파일의 내용 전체를 붙여 넣어 주세요." },
  webhookSecret: { TOO_SHORT: "16자 이상이어야 합니다." },
};

function Status({ item }: { item: ServiceView }) {
  if (item.checkError) return <Tag size="sm" type="red">확인 필요</Tag>;
  return item.source ? <Tag size="sm" type="green">연결됨</Tag> : <Tag size="sm" type="gray">연결 안 됨</Tag>;
}
function detail({ service, config, source }: ServiceView) {
  if (!source) return "—";
  if (service === "github") return config.slug ?? "—";
  if (service === "jira") return [config.site?.replace("https://", ""), config.account ?? config.email].filter(Boolean).join(" · ");
  return config.model ?? "—";
}

export function ServicesTab({ guarded, onOpenGithub }: { guarded: Guard; onOpenGithub: () => void }) {
  const [view, setView] = useState<ServicesView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [editing, setEditing] = useState<ServiceView | null>(null);
  const [leaving, setLeaving] = useState<ServiceView | null>(null);
  const [project, setProject] = useState<JiraProjectView | null>(null);
  const { run, banner, busy } = useAction();

  const load = useCallback(() => api<ServicesView>("GET", "/admin/services").then((next) => {
    setView(next);
    setLoadError("");
  }, (failure) => setLoadError(failureText(failure))), []);
  useEffect(() => void load(), [load]);

  if (!view) return loadError ? <LoadError text={loadError} onRetry={() => void load()} /> : <SkeletonText paragraph lineCount={4} />;
  const put = (next: ServiceView) => setView((now) => now && { ...now, services: now.services.map((item) => (item.service === next.service ? next : item)) });
  const find = (service: ServiceName) => view.services.find((item) => item.service === service)!;
  const missing = find("github").config.missing ?? [];

  return (
    <>
      {banner}
      {loadError ? <LoadError className="mb-4" text={loadError} onRetry={() => void load()} /> : null}
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">
        연결 값은 서비스에 확인한 뒤 암호화해 저장하고 다시 보여 주지 않습니다. 저장하면 서버를 다시 시작하지 않아도 적용됩니다. 여기서 연결하지 않은 서비스는 서버 환경 파일의 값을 씁니다.
      </p>
      <Table size="lg" aria-label="외부 서비스">
        <TableHead>
          <TableRow>
            <TableHeader>서비스</TableHeader>
            <TableHeader>상태</TableHeader>
            <TableHeader>계정·모델</TableHeader>
            <TableHeader>마지막 확인</TableHeader>
            <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {view.services.map((item) => {
            const { name, use } = SERVICES[item.service];
            return (
              <TableRow key={item.service}>
                <TableCell>
                  {name}
                  <span className="block text-xs text-(--cds-text-helper)">{use}</span>
                </TableCell>
                <TableCell>
                  <Status item={item} />
                  {item.source === "env" ? <span className="block text-xs text-(--cds-text-helper)">환경 파일 값</span> : null}
                  {item.checkError ? <span className="block max-w-xs text-xs text-(--cds-text-error)">{CHECK_TEXT[item.checkError]}</span> : null}
                </TableCell>
                <TableCell className="break-all">{detail(item)}</TableCell>
                <TableCell>{item.checkedAt ? dateTime(item.checkedAt) : "—"}</TableCell>
                <TableCell>
                  <div className="flex flex-wrap justify-end gap-1">
                    {item.source ? (
                      <Button size="sm" kind="ghost" disabled={busy} aria-label={`${name} 연결 확인`} onClick={() => void run(async () => {
                        const next = await api<ServiceView>("POST", `/admin/services/${item.service}/check`);
                        put(next);
                        if (next.checkError) throw new ApiFailure(422, "CHECK", `${name}: ${CHECK_TEXT[next.checkError]}`);
                      }, `${name} 연결을 확인했습니다.`)}>
                        연결 확인
                      </Button>
                    ) : null}
                    <Button size="sm" kind={item.source ? "ghost" : "tertiary"} disabled={busy} aria-label={`${name} ${item.source === "settings" ? "변경" : "연결"}`} onClick={() => setEditing(item)}>
                      {item.source === "settings" ? "변경" : "연결"}
                    </Button>
                    {item.source === "settings" ? (
                      <Button size="sm" kind="danger--ghost" disabled={busy} aria-label={`${name} 연결 해제`} onClick={() => setLeaving(item)}>
                        연결 해제
                      </Button>
                    ) : null}
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {missing.length ? (
        <InlineNotification className="mt-4" kind="warning" lowContrast hideCloseButton title="GitHub App에 빠진 권한이나 이벤트가 있습니다."
          subtitle={`${missing.join(", ")} — GitHub의 App 설정에서 추가하고 설치 화면에서 승인한 뒤 연결 확인을 눌러 주세요.`} />
      ) : null}
      {find("github").source ? (
        <p className="mt-4 text-sm">
          저장소를 쓰려면 GitHub 탭에서 App을 설치하고 저장소를 허용해야 합니다. <Button size="sm" kind="ghost" onClick={onOpenGithub}>GitHub 탭 열기</Button>
        </p>
      ) : null}

      <h2 className="mb-2 mt-8 text-lg font-semibold">프로젝트별 Jira 키</h2>
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">프로젝트마다 조회와 게시를 허용할 Jira 프로젝트를 고릅니다. 고르지 않은 Jira 프로젝트의 이슈는 쓸 수 없습니다.</p>
      {view.projects.length ? (
        <Table size="md" aria-label="프로젝트별 Jira 키">
          <TableHead>
            <TableRow>
              <TableHeader>프로젝트</TableHeader>
              <TableHeader>Jira 키</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {view.projects.map((item) => (
              <TableRow key={item.id}>
                <TableCell>{item.name}</TableCell>
                <TableCell>{item.keys.join(", ") || "—"}{item.source === "env" ? " (환경 파일 값)" : ""}</TableCell>
                <TableCell className="text-right">
                  <Button size="sm" kind="ghost" disabled={!find("jira").source} aria-label={`${item.name} Jira 키 고르기`} onClick={() => setProject(item)}>고르기</Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : <Empty text="프로젝트가 없습니다. 프로젝트를 먼저 만들어 주세요." />}

      <h2 className="mb-2 mt-8 text-lg font-semibold">내 PC의 AI 도구</h2>
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">
        Codex, Claude Code, Gemini CLI, Ollama, LM Studio는 서버가 아니라 내 PC의 로컬 에이전트로 씁니다. 로그인은 그 PC의 터미널에서 하고, 상태는 약 1분마다 갱신됩니다.
      </p>
      <Agents agents={view.agents} />
      <Button className="mt-4" size="sm" kind="tertiary" disabled={busy} onClick={() => void run(load)}>상태 새로 고침</Button>

      {editing ? (
        <ConnectModal item={editing} info={view.github} guarded={guarded} onClose={() => setEditing(null)} onSaved={(next) => {
          put(next);
          setEditing(null);
          void run(load, `${SERVICES[next.service].name}에 연결했습니다.`);
        }} />
      ) : null}
      {project ? (
        <JiraKeysModal project={project} onClose={() => setProject(null)} onSaved={() => {
          setProject(null);
          void run(load, "Jira 키를 저장했습니다.");
        }} />
      ) : null}
      <Modal open={!!leaving} danger size="sm" modalHeading={`${leaving ? SERVICES[leaving.service].name : ""} 연결 해제`} primaryButtonText="연결 해제" secondaryButtonText="취소" primaryButtonDisabled={busy}
        onRequestClose={() => setLeaving(null)}
        onRequestSubmit={async () => {
          const target = leaving!;
          await run(async () => put(await guarded(() => api<ServiceView>("POST", `/admin/services/${target.service}/disconnect`, { body: { expectedVersion: target.version } }))), `${SERVICES[target.service].name} 연결을 해제했습니다.`);
          setLeaving(null);
        }}>
        <p className="text-sm">저장한 인증 정보를 지웁니다. 서버 환경 파일에 값이 있으면 그 값을 다시 씁니다. 발급한 토큰이나 키는 해당 서비스에서 따로 폐기해 주세요.</p>
      </Modal>
    </>
  );
}

function Agents({ agents }: { agents: AgentToolView[] }) {
  if (!agents.length) return <Empty text="연결된 로컬 에이전트가 없습니다. 개발 PC에서 unknot CLI의 에이전트를 실행하면 여기에 나타납니다." />;
  return (
    <Table size="md" aria-label="내 PC의 AI 도구">
      <TableHead>
        <TableRow>
          <TableHeader>PC · 저장소</TableHeader>
          <TableHeader>에이전트</TableHeader>
          <TableHeader>AI 도구</TableHeader>
        </TableRow>
      </TableHead>
      <TableBody>
        {agents.map((agent) => (
          <TableRow key={agent.id}>
            <TableCell>{agent.name}<span className="block text-xs text-(--cds-text-helper)">{agent.repo}</span></TableCell>
            <TableCell>
              <Tag size="sm" type={agent.online ? "green" : "gray"}>{agent.online ? "연결됨" : "꺼짐"}</Tag>
              {agent.online ? null : <span className="block text-xs text-(--cds-text-helper)">마지막 {dateTime(agent.seenAt)}</span>}
            </TableCell>
            <TableCell>
              {agent.tools.length ? (
                <ul className="space-y-1 py-2">
                  {agent.tools.map((tool) => {
                    const local = tool.provider === "ollama" || tool.provider === "lmstudio";
                    const { name, login } = TOOLS[tool.provider];
                    return (
                      <li key={tool.provider}>
                        {name}{" "}
                        <Tag size="sm" type={local || tool.login ? "green" : tool.login === false ? "red" : "gray"}>
                          {local ? `모델 ${tool.models.length}개` : tool.login ? "로그인됨" : tool.login === false ? "로그인 필요" : "설치됨 · 로그인 확인 불가"}
                        </Tag>
                        {tool.login === false && login ? <span className="text-xs"> 터미널에서 <code>{login}</code></span> : null}
                      </li>
                    );
                  })}
                </ul>
              ) : "찾은 도구 없음"}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

const External = ({ href, children }: { href: string; children: ReactNode }) => <Link href={href} target="_blank" rel="noreferrer">{children}</Link>;

function ConnectModal({ item, info, guarded, onClose, onSaved }: { item: ServiceView; info: ServicesView["github"]; guarded: Guard; onClose: () => void; onSaved: (next: ServiceView) => void }) {
  const { service, config } = item;
  const saved = item.source === "settings";
  const [values, setValues] = useState<Record<string, string>>(
    service === "github" ? { appId: config.appId ?? "", clientId: config.clientId ?? "" }
      : service === "jira" ? { site: config.site ?? "", email: config.email ?? "" }
        : { model: config.model ?? "claude-haiku-5-5" },
  );
  const [owner, setOwner] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const field = (name: string) => ({
    id: `service-${name}`, value: values[name] ?? "", invalid: !!errors[name], invalidText: errors[name], autoComplete: "off",
    onChange: (event: { target: { value: string } }) => setValues((now) => ({ ...now, [name]: event.target.value })),
  });
  const keep = saved ? "비우면 저장된 값을 그대로 씁니다." : undefined;

  async function save() {
    if (busy) return;
    setBusy(true);
    setErrors({});
    const body = { expectedVersion: item.version, ...Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()]).filter(([, value]) => value)) };
    try {
      onSaved(await guarded(() => api<ServiceView>("PUT", `/admin/services/${service}`, { body })));
    } catch (failure) {
      setBusy(false);
      if (failure instanceof ApiFailure && failure.code === "REAUTH_CANCELLED") return;
      if (failure instanceof ApiFailure && failure.fields.length) return setErrors(Object.fromEntries(failure.fields.map((f) => [f.field, ERROR_TEXT[f.field]?.[f.code] ?? fieldText(f.code)!])));
      setErrors({ general: failure instanceof ApiFailure && failure.code === "VERSION_CONFLICT" ? "다른 사람이 먼저 바꿨습니다. 창을 닫고 새로 고친 뒤 다시 시도해 주세요." : failureText(failure) });
    }
  }

  return (
    <Modal open size="md" modalHeading={`${SERVICES[service].name} ${saved ? "연결 변경" : "연결"}`} primaryButtonText={busy ? "확인하는 중…" : "확인하고 저장"} secondaryButtonText="취소" primaryButtonDisabled={busy} onRequestClose={onClose} onRequestSubmit={() => void save()}>
      <Stack gap={6}>
        {errors.general ? <InlineNotification kind="error" lowContrast hideCloseButton title={errors.general} /> : null}
        {service === "github" ? (
          <>
            <TextInput id="service-owner" labelText="GitHub 조직 이름 (선택)" helperText="저장소가 있는 조직. 비우면 개인 계정에 App을 만듭니다." value={owner} onChange={(event) => setOwner(event.target.value.trim())} />
            <ol className="list-decimal space-y-2 pl-5 text-sm">
              <li><External href={githubRegistrationUrl(info, owner)}>GitHub App 등록 화면 열기</External> — 권한과 주소가 채워져 있습니다. 이름만 겹치지 않게 바꾸고 만드세요.</li>
              <li>{info.webhookReachable ? "Webhook secret 칸에 16자 이상의 임의 값을 넣고, 아래에도 같은 값을 넣습니다." : "이 서버 주소에는 GitHub가 웹훅을 보낼 수 없어 웹훅을 끈 채로 만듭니다. PR·배포 상태는 자동으로 들어오지 않습니다."}</li>
              <li>만든 App 화면에서 App ID와 Client ID를 복사하고, Client secret과 Private key를 발급합니다.</li>
              <li>저장한 뒤 GitHub 탭에서 App을 설치하고 저장소를 고릅니다.</li>
            </ol>
            <p className="break-all text-xs text-(--cds-text-helper)">Callback URL: {info.callbackUrl}</p>
            <TextInput {...field("appId")} labelText="App ID" inputMode="numeric" />
            <TextInput {...field("clientId")} labelText="Client ID" />
            <PasswordInput {...field("clientSecret")} labelText="Client secret" helperText={keep ?? "설치를 연결할 때 확인됩니다."} autoComplete="new-password" />
            <TextArea {...field("privateKey")} labelText="Private key (.pem 내용)" helperText={keep} rows={4} spellCheck={false} />
            <PasswordInput {...field("webhookSecret")} labelText="Webhook secret (웹훅을 쓸 때)" helperText={keep} autoComplete="new-password" />
          </>
        ) : service === "jira" ? (
          <>
            <ol className="list-decimal space-y-2 pl-5 text-sm">
              <li><External href="https://id.atlassian.com/manage-profile/security/api-tokens">Atlassian API 토큰 화면 열기</External></li>
              <li><strong>Create API token</strong>을 누릅니다. scopes가 있는 토큰은 주소가 달라 쓸 수 없습니다.</li>
              <li>토큰을 복사해 아래에 넣습니다. 이 계정이 볼 수 있는 이슈만 조회되고, 게시한 댓글도 이 계정 이름으로 남습니다.</li>
            </ol>
            <TextInput {...field("site")} labelText="Jira 주소" placeholder="https://회사이름.atlassian.net" />
            <TextInput {...field("email")} labelText="Atlassian 계정 이메일" type="email" />
            <PasswordInput {...field("token")} labelText="API 토큰" helperText={keep} autoComplete="new-password" />
          </>
        ) : (
          <>
            <ol className="list-decimal space-y-2 pl-5 text-sm">
              <li><External href="https://platform.claude.com/settings/keys">Claude Console의 API 키 화면 열기</External></li>
              <li>키를 만들어 아래에 넣습니다. 사용료는 이 키의 Console 조직에 청구됩니다.</li>
            </ol>
            <PasswordInput {...field("apiKey")} labelText="API 키" helperText={keep} autoComplete="new-password" />
            <TextInput {...field("model")} labelText="모델" helperText="티켓 분류와 코드 분석에 씁니다. 모델에 따라 사용료가 다릅니다." />
            <p className="text-xs text-(--cds-text-helper)">연결 확인은 모델 정보만 조회해 사용료가 없습니다. 크레딧 잔액은 확인하지 못합니다.</p>
          </>
        )}
      </Stack>
    </Modal>
  );
}

type Remote = { key: string; name: string };
function JiraKeysModal({ project, onClose, onSaved }: { project: JiraProjectView; onClose: () => void; onSaved: () => void }) {
  const [items, setItems] = useState<Remote[] | null>(null);
  const [keys, setKeys] = useState(project.keys);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    api<{ items: Remote[] }>("GET", "/admin/services/jira/projects").then(({ items: found }) => {
      // 지금 계정으로 보이지 않는 키도 남겨 두어, 저장할 때 조용히 빠지지 않게 한다.
      const lost = project.keys.filter((key) => !found.some((item) => item.key === key)).map((key) => ({ key, name: "지금 계정으로 볼 수 없음" }));
      if (live) setItems([...found, ...lost]);
    }, (failure) => live && setError(failureText(failure)));
    return () => { live = false; };
  }, [project]);
  async function save() {
    setBusy(true);
    try {
      await api("PUT", `/admin/services/jira/projects/${project.id}`, { body: { expectedKeys: project.keys, keys } });
      onSaved();
    } catch (failure) {
      setError(failureText(failure));
      setBusy(false);
    }
  }
  return (
    <Modal open size="sm" hasScrollingContent={false} modalHeading={`${project.name} · Jira 키`} primaryButtonText="저장" secondaryButtonText="취소" primaryButtonDisabled={busy || !items || keys.length > 20} onRequestClose={onClose} onRequestSubmit={() => void save()}>
      <Stack gap={5}>
        {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} /> : null}
        {items ? (
          <FilterableMultiSelect id="jira-keys" titleText="Jira 프로젝트 (20개까지)" placeholder="이름이나 키로 찾기" items={items} initialSelectedItems={items.filter((item) => project.keys.includes(item.key))}
            itemToString={(item: Remote | null) => (item ? `${item.key} · ${item.name}` : "")} onChange={({ selectedItems }: { selectedItems: Remote[] }) => setKeys(selectedItems.map((item) => item.key))} />
        ) : error ? null : <SkeletonText paragraph lineCount={2} />}
        <p className="text-sm">선택: {keys.join(", ") || "없음"}</p>
      </Stack>
    </Modal>
  );
}
