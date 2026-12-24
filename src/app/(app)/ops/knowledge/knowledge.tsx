"use client";

import {
  Button, ContentSwitcher, InlineNotification, RadioButton, RadioButtonGroup, Select, SelectItem, SkeletonText, Stack, Switch, Table, TableBody, TableCell, TableHead,
  TableHeader, TableRow, Tag, TextArea, TextInput,
} from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { LinkButton } from "@/components/link-button";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  api, ApiFailure, ARTICLE_ACTION_NAMES, ARTICLE_STATUS_NAMES, ARTICLE_STATUS_TAGS, AUDIENCE_NAMES, CONFLICT_TEXT, dateTime, failureText, isConflict,
} from "@/lib/api";

export type ArticleRow = {
  id: string;
  slug: string;
  title: string;
  audience: string;
  status: string;
  version: number;
  createdBy: { name: string };
  updatedBy: { name: string };
  submittedAt: string | null;
  published: { by: { name: string }; at: string } | null;
  ticketCount: number;
  can: string[];
  createdAt: string;
  updatedAt: string;
};
type Article = ArticleRow & { body: string };
type Page = { items: ArticleRow[]; nextCursor: string | null };
type Note = { kind: "success" | "error" | "warning"; text: string };

/** 공개 FAQ에 들어가면 안 되는 내부 참조(코드·상태 정의서 16.4). 서버와 같은 규칙으로 미리 알린다. */
export const INTERNAL_REFERENCE = /TKT-\d+|\/ops\/|\/admin\//i;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const PUBLISH_BLOCKED = "공개 FAQ 본문에 티켓 번호(TKT-숫자)나 직원 화면 주소(/ops/, /admin/)가 있어 게시할 수 없습니다. 본문에서 빼고 다시 검토를 요청하세요.";

const pathOf = (audience: string, status: string, q: string, cursor?: string | null) => {
  const query = new URLSearchParams({ audience });
  if (status) query.set("status", status);
  if (q.trim()) query.set("q", q.trim());
  if (cursor) query.set("cursor", cursor);
  return `/knowledge-articles?${query}`;
};

/** SCR-43 FAQ·지식 관리. 공개 FAQ와 내부 문서를 나눠 보고, 문서 하나를 열어 편집·검토·게시한다. */
export function Knowledge({ isAdmin, initialArticle }: { isAdmin: boolean; initialArticle?: string }) {
  const [audience, setAudience] = useState("public");
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [term, setTerm] = useState("");
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState("");
  const [more, setMore] = useState(false);
  const [tick, setTick] = useState(0);
  const [openId, setOpenId] = useState<string | null>(initialArticle ?? null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let live = true;
    api<Page>("GET", pathOf(audience, status, q)).then(
      (next) => {
        if (!live) return;
        setPage(next);
        setError("");
      },
      (failure) => live && setError(failureText(failure)),
    );
    return () => {
      live = false;
    };
  }, [audience, status, q, tick]);

  const reset = () => setPage(null);
  const loadMore = async () => {
    if (!page?.nextCursor) return;
    setMore(true);
    try {
      const next = await api<Page>("GET", pathOf(audience, status, q, page.nextCursor));
      setPage({ items: [...page.items, ...next.items], nextCursor: next.nextCursor });
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setMore(false);
    }
  };
  const open = (id: string | null) => {
    setOpenId(id);
    window.history.replaceState(null, "", id ? `/ops/knowledge?article=${id}` : "/ops/knowledge");
  };

  if (openId)
    return (
      <ArticleView
        key={openId}
        articleId={openId}
        isAdmin={isAdmin}
        onBack={() => {
          open(null);
          setTick((n) => n + 1);
        }}
      />
    );

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <ContentSwitcher
          className="w-72"
          size="md"
          selectedIndex={audience === "public" ? 0 : 1}
          onChange={({ name }) => {
            reset();
            setAudience(name === "internal" ? "internal" : "public");
          }}
        >
          <Switch name="public" text="공개 FAQ" />
          <Switch name="internal" text="내부 문서" />
        </ContentSwitcher>
        <div className="flex gap-2">
          {audience === "public" ? (
            <LinkButton kind="ghost" size="md" href="/portal/faq">
              고객용 FAQ 보기
            </LinkButton>
          ) : null}
          <Button size="md" onClick={() => setCreating(true)}>
            새 문서 작성
          </Button>
        </div>
      </div>
      <p className="mb-4 text-sm text-(--cds-text-secondary)">
        {audience === "public"
          ? "게시된 공개 FAQ는 로그인한 고객 포털의 자주 묻는 질문에 보입니다. 고객별 내용이나 티켓 번호, 직원 화면 주소는 넣지 마세요."
          : "내부 문서는 관리자·담당자만 봅니다. 장애 대응 절차나 처리 기준을 적어 두세요."}
      </p>
      <form
        className="mb-4 flex flex-wrap items-end gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (term.trim() === q) return;
          reset();
          setQ(term.trim());
        }}
      >
        <div className="min-w-56 flex-1">
          <TextInput id="article-q" labelText="문서 검색" placeholder="제목이나 본문의 말" value={term} onChange={(e) => setTerm(e.target.value)} />
        </div>
        <div className="w-40">
          <Select
            id="article-status"
            labelText="상태"
            value={status}
            onChange={(e) => {
              reset();
              setStatus(e.target.value);
            }}
          >
            <SelectItem value="" text="전체" />
            {Object.entries(ARTICLE_STATUS_NAMES).map(([value, text]) => (
              <SelectItem key={value} value={value} text={text} />
            ))}
          </Select>
        </div>
        <Button type="submit" size="md" kind="tertiary">
          검색
        </Button>
      </form>
      {error ? <InlineNotification className="mb-4" kind="error" lowContrast hideCloseButton title={error} /> : null}
      {!page ? (
        error ? null : <SkeletonText paragraph lineCount={5} />
      ) : page.items.length === 0 ? (
        <p className="bg-app-surface-muted px-4 py-6 text-center text-sm text-(--cds-text-secondary)">
          {q || status ? "조건에 맞는 문서가 없습니다." : audience === "public" ? "공개 FAQ가 없습니다. 반복되는 문의의 답을 문서로 남겨 보세요." : "내부 문서가 없습니다."}
        </p>
      ) : (
        <>
          <Table size="md" aria-label={audience === "public" ? "공개 FAQ 목록" : "내부 문서 목록"}>
            <TableHead>
              <TableRow>
                <TableHeader>문서 제목</TableHeader>
                <TableHeader>상태</TableHeader>
                <TableHeader>연결 티켓</TableHeader>
                <TableHeader>최근 수정</TableHeader>
              </TableRow>
            </TableHead>
            <TableBody>
              {page.items.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>
                    <button type="button" className="cds--link text-left" onClick={() => open(row.id)}>
                      {row.title}
                    </button>
                    <span className="block font-mono text-xs text-(--cds-text-helper)">{row.slug}</span>
                  </TableCell>
                  <TableCell>
                    <Tag size="sm" type={ARTICLE_STATUS_TAGS[row.status] ?? "gray"}>
                      {ARTICLE_STATUS_NAMES[row.status] ?? row.status}
                    </Tag>
                  </TableCell>
                  <TableCell>{row.ticketCount}건</TableCell>
                  <TableCell className="whitespace-nowrap">
                    {dateTime(row.updatedAt)}
                    <span className="block text-xs text-(--cds-text-helper)">{row.updatedBy.name}</span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {page.nextCursor ? (
            <Button className="mt-3" size="md" kind="ghost" disabled={more} onClick={() => void loadMore()}>
              {more ? "불러오는 중…" : "더 보기"}
            </Button>
          ) : null}
        </>
      )}
      {creating ? (
        <ArticleEditor
          article={null}
          defaultAudience={audience}
          onClose={() => setCreating(false)}
          onSaved={(saved) => {
            setCreating(false);
            open(saved.id);
          }}
        />
      ) : null}
    </div>
  );
}

// ── 문서 하나 ───────────────────────────────────────────────────

function ArticleView({ articleId, isAdmin, onBack }: { articleId: string; isAdmin: boolean; onBack(): void }) {
  const [article, setArticle] = useState<Article | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => api<Article>("GET", `/knowledge-articles/${articleId}`).then(setArticle, setLoadError), [articleId]);
  useEffect(() => {
    void reload();
  }, [reload]);

  if (loadError)
    return (
      <div>
        <InlineNotification kind="error" lowContrast hideCloseButton title={loadError instanceof ApiFailure && loadError.status === 404 ? "문서를 찾을 수 없습니다." : failureText(loadError)} />
        <Button className="mt-4" kind="ghost" size="sm" onClick={onBack}>
          목록으로 돌아가기
        </Button>
      </div>
    );
  if (!article) return <SkeletonText paragraph lineCount={8} />;

  const leaks = article.audience === "public" && INTERNAL_REFERENCE.test(article.body);
  const actions = article.can.filter((a) => a !== "edit");
  const transition = async (action: string) => {
    setBusy(true);
    setNote(null);
    try {
      setArticle(await api<Article>("POST", `/knowledge-articles/${article.id}/transitions`, { body: { action, expectedVersion: article.version } }));
      setNote({ kind: "success", text: `${ARTICLE_ACTION_NAMES[action] ?? action}했습니다.` });
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.code === "VERSION_CONFLICT") {
        await reload();
        setNote({ kind: "warning", text: CONFLICT_TEXT });
      } else if (failure instanceof ApiFailure && failure.code === "INVALID_TRANSITION") {
        await reload();
        setNote({ kind: "warning", text: "다른 사람이 먼저 상태를 바꿨습니다. 최신 상태를 다시 불러왔습니다." });
      } else if (failure instanceof ApiFailure && failure.fieldCode("body") === "NOT_ALLOWED") setNote({ kind: "error", text: PUBLISH_BLOCKED });
      else setNote({ kind: "error", text: failureText(failure) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <article>
      <button type="button" className="cds--link text-sm" onClick={onBack}>
        ← 목록으로 돌아가기
      </button>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Tag size="sm" type={article.audience === "public" ? "teal" : "warm-gray"}>
              {AUDIENCE_NAMES[article.audience] ?? article.audience}
            </Tag>
            <Tag size="sm" type={ARTICLE_STATUS_TAGS[article.status] ?? "gray"}>
              {ARTICLE_STATUS_NAMES[article.status] ?? article.status}
            </Tag>
            <span className="font-mono text-xs text-(--cds-text-helper)">{article.slug}</span>
          </div>
          <h1 className="mt-2 break-words text-2xl font-semibold">{article.title}</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          {article.can.includes("edit") ? (
            <Button kind="tertiary" size="md" disabled={busy} onClick={() => setEditing(true)}>
              문서 편집
            </Button>
          ) : null}
          {actions.map((action) => (
            <Button key={action} kind={action === "publish" ? "primary" : action === "unpublish" ? "danger--tertiary" : "secondary"} size="md" disabled={busy} onClick={() => void transition(action)}>
              {ARTICLE_ACTION_NAMES[action] ?? action}
            </Button>
          ))}
        </div>
      </div>
      {note ? <InlineNotification className="mt-4" kind={note.kind} lowContrast title={note.text} role={note.kind === "error" ? "alert" : "status"} onCloseButtonClick={() => setNote(null)} /> : null}
      {leaks ? (
        <InlineNotification
          className="mt-4"
          kind="warning"
          lowContrast
          hideCloseButton
          title="본문에 티켓 번호나 직원 화면 주소가 있습니다."
          subtitle="공개 FAQ는 TKT-번호, /ops/, /admin/ 주소가 있으면 게시할 수 없습니다. 본문을 고친 뒤 검토를 요청하세요."
        />
      ) : null}
      {article.status === "in_review" && !isAdmin ? <p className="mt-3 text-sm text-(--cds-text-secondary)">검토 중입니다. 관리자가 승인·게시하거나 초안으로 되돌립니다.</p> : null}
      {article.status === "published" && article.audience === "public" ? (
        <p className="mt-3 text-sm">
          고객 포털에 게시돼 있습니다.{" "}
          <Link className="cds--link" href={`/portal/faq/${article.slug}`}>
            고객 화면에서 보기
          </Link>
        </p>
      ) : null}

      <div className="mt-6 grid gap-6 md:grid-cols-[1fr_16rem]">
        <section className="whitespace-pre-wrap break-words border border-(--cds-border-subtle-00) p-4 text-sm leading-6">{article.body}</section>
        <dl className="text-sm">
          {(
            [
              ["작성", `${article.createdBy.name} · ${dateTime(article.createdAt)}`],
              ["최근 수정", `${article.updatedBy.name} · ${dateTime(article.updatedAt)}`],
              ["검토 요청", article.submittedAt ? dateTime(article.submittedAt) : "—"],
              ["게시", article.published ? `${article.published.by.name} · ${dateTime(article.published.at)}` : "—"],
              ["연결 티켓", `${article.ticketCount}건`],
            ] as const
          ).map(([label, value]) => (
            <div key={label} className="py-1.5">
              <dt className="text-xs text-(--cds-text-helper)">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      {editing ? (
        <ArticleEditor
          article={article}
          defaultAudience={article.audience}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            setArticle(saved);
            setEditing(false);
            setNote({ kind: "success", text: article.status === "draft" ? "문서를 저장했습니다." : "문서를 저장했습니다. 초안이 되었으니 다시 검토를 요청하세요." });
          }}
          onConflict={() => {
            setEditing(false);
            void reload();
            setNote({ kind: "warning", text: CONFLICT_TEXT });
          }}
        />
      ) : null}
    </article>
  );
}

// ── 작성·편집 ───────────────────────────────────────────────────

function ArticleEditor({
  article,
  defaultAudience,
  onClose,
  onSaved,
  onConflict,
}: {
  article: Article | null;
  defaultAudience: string;
  onClose(): void;
  onSaved(article: Article): void;
  onConflict?(): void;
}) {
  const [form, setForm] = useState({ title: article?.title ?? "", body: article?.body ?? "", audience: article?.audience ?? defaultAudience, slug: article?.slug ?? "" });
  const [slugError, setSlugError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));
  const slug = form.slug.trim();
  const badSlug = !!slug && (slug.length < 3 || slug.length > 80 || !SLUG.test(slug));
  const leaks = form.audience === "public" && INTERNAL_REFERENCE.test(form.body);

  return (
    <Modal
      open
      size="lg"
      modalHeading={article ? "문서 편집" : "새 문서 작성"}
      primaryButtonText={busy ? "저장하는 중…" : "저장"}
      secondaryButtonText="취소"
      primaryButtonDisabled={busy || !form.title.trim() || !form.body.trim() || badSlug || (!!article && !slug)}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        setBusy(true);
        setError("");
        setSlugError("");
        try {
          let saved: Article;
          if (article) {
            const body: Record<string, unknown> = { expectedVersion: article.version };
            if (form.title.trim() !== article.title) body.title = form.title.trim();
            if (form.body !== article.body) body.body = form.body;
            if (form.audience !== article.audience) body.audience = form.audience;
            if (slug !== article.slug) body.slug = slug;
            saved = await api<Article>("PATCH", `/knowledge-articles/${article.id}`, { body });
          } else {
            saved = await api<Article>("POST", "/knowledge-articles", { body: { title: form.title.trim(), body: form.body, audience: form.audience, ...(slug ? { slug } : {}) } });
          }
          onSaved(saved);
        } catch (failure) {
          if (isConflict(failure) && onConflict) return onConflict();
          if (failure instanceof ApiFailure && failure.fieldCode("slug")) setSlugError(failure.fieldCode("slug") === "DUPLICATE" ? "이미 쓰는 주소입니다." : "영문 소문자, 숫자, 하이픈(-)으로 3~80자를 적어 주세요.");
          else setError(failureText(failure));
        } finally {
          setBusy(false);
        }
      }}
    >
      <Stack gap={5}>
        {article && article.status !== "draft" ? (
          <InlineNotification
            kind="warning"
            lowContrast
            hideCloseButton
            title={article.status === "published" ? "게시된 문서를 고치면 바로 초안이 됩니다." : "검토 중인 문서를 고치면 초안으로 돌아갑니다."}
            subtitle={
              article.status === "published"
                ? article.audience === "public"
                  ? "저장하는 즉시 고객 포털 FAQ에서 빠집니다. 다시 검토를 요청하고 관리자가 게시해야 보입니다."
                  : "다시 검토를 요청하고 관리자가 게시해야 게시 상태가 됩니다."
                : "저장한 뒤 다시 검토를 요청하세요."
            }
          />
        ) : null}
        {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} role="alert" /> : null}
        <RadioButtonGroup legendText="공개 범위" name="article-audience" valueSelected={form.audience} onChange={(value) => set({ audience: String(value) })}>
          <RadioButton id="article-public" labelText="공개 FAQ (고객 포털)" value="public" />
          <RadioButton id="article-internal" labelText="내부 문서 (직원만)" value="internal" />
        </RadioButtonGroup>
        <TextInput id="article-title" labelText="제목" maxLength={200} value={form.title} onChange={(e) => set({ title: e.target.value })} />
        <TextInput
          id="article-slug"
          labelText={article ? "문서 주소" : "문서 주소 (선택)"}
          helperText={article ? "고객 FAQ 주소의 끝부분입니다. 바꾸면 예전 주소는 열리지 않습니다." : "비우면 kb-로 시작하는 주소를 만듭니다. 영문 소문자, 숫자, 하이픈(-) 3~80자."}
          placeholder="reset-password"
          maxLength={80}
          invalid={badSlug || !!slugError}
          invalidText={slugError || "영문 소문자, 숫자, 하이픈(-)으로 3~80자를 적어 주세요."}
          value={form.slug}
          onChange={(e) => set({ slug: e.target.value.toLowerCase() })}
        />
        <TextArea id="article-body" labelText="본문" rows={12} maxCount={50000} enableCounter value={form.body} onChange={(e) => set({ body: e.target.value })} />
        {leaks ? (
          <InlineNotification
            kind="warning"
            lowContrast
            hideCloseButton
            title="공개 FAQ에 티켓 번호나 직원 화면 주소가 있습니다."
            subtitle="TKT-번호, /ops/, /admin/ 주소가 있으면 게시할 때 거절됩니다. 저장은 할 수 있습니다."
          />
        ) : null}
      </Stack>
    </Modal>
  );
}
