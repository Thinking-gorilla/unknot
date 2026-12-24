"use client";

import { InlineNotification, Search, SkeletonText } from "@carbon/react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { LinkButton } from "@/components/link-button";
import { api, ApiFailure, failureText } from "@/lib/api";

type Item = { slug: string; title: string; publishedAt: string };
type Article = { slug: string; title: string; body: string; publishedAt: string };

const day = (value: string) => new Date(value).toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" });

/** 게시된 공개 FAQ 목록과 검색. */
export function FaqList({ initialQuery }: { initialQuery: string }) {
  const [term, setTerm] = useState(initialQuery);
  const [q, setQ] = useState(initialQuery);
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    window.history.replaceState(null, "", q ? `/portal/faq?q=${encodeURIComponent(q)}` : "/portal/faq");
    api<{ items: Item[] }>("GET", `/faq${q ? `?q=${encodeURIComponent(q)}` : ""}`).then(
      (page) => {
        if (!live) return;
        setItems(page.items);
        setError("");
      },
      (failure) => live && setError(failureText(failure)),
    );
    return () => {
      live = false;
    };
  }, [q]);

  const submit = (value: string) => {
    if (value.trim() === q) return;
    setItems(null);
    setQ(value.trim());
  };

  return (
    <div className="max-w-3xl">
      <form
        className="mb-6"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          submit(term);
        }}
      >
        <Search
          id="faq-search"
          size="lg"
          labelText="FAQ 검색"
          placeholder="궁금한 내용을 입력하세요 (예: 비밀번호)"
          closeButtonLabelText="검색어 지우기"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          onClear={() => {
            setTerm("");
            submit("");
          }}
        />
      </form>
      {error ? <InlineNotification kind="error" lowContrast hideCloseButton title={error} /> : null}
      {!items ? (
        error ? null : <SkeletonText paragraph lineCount={5} />
      ) : items.length === 0 ? (
        <div className="bg-app-surface-muted px-4 py-8 text-center text-sm text-(--cds-text-secondary)">
          <p>{q ? `"${q}"에 맞는 질문이 없습니다.` : "아직 등록된 질문이 없습니다."}</p>
          <LinkButton className="mt-3" size="md" href="/portal/tickets/new">
            요청 등록
          </LinkButton>
        </div>
      ) : (
        <ul className="border-t border-(--cds-border-subtle-00)">
          {items.map((item) => (
            <li key={item.slug} className="border-b border-(--cds-border-subtle-00)">
              <Link className="block px-2 py-4 hover:bg-app-surface-muted" href={`/portal/faq/${item.slug}`}>
                <span className="block font-semibold text-(--cds-link-primary)">{item.title}</span>
                <span className="mt-1 block text-xs text-(--cds-text-helper)">{day(item.publishedAt)} 게시</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-6 text-sm text-(--cds-text-secondary)">
        찾는 답이 없나요?{" "}
        <Link className="cds--link" href="/portal/tickets/new">
          요청을 등록
        </Link>
        하면 담당자가 답해 드립니다.
      </p>
    </div>
  );
}

/** FAQ 문서 하나. 게시된 공개 문서가 아니면 찾을 수 없다고 알린다. */
export function FaqArticle({ slug }: { slug: string }) {
  const [article, setArticle] = useState<Article | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api<Article>("GET", `/faq/${encodeURIComponent(slug)}`).then(setArticle, setError);
  }, [slug]);
  return (
    <article className="max-w-3xl">
      <Link className="cds--link text-sm" href="/portal/faq">
        ← 자주 묻는 질문
      </Link>
      {error ? (
        <InlineNotification
          className="mt-4"
          kind={error instanceof ApiFailure && error.status === 404 ? "info" : "error"}
          lowContrast
          hideCloseButton
          title={error instanceof ApiFailure && error.status === 404 ? "찾는 질문이 없습니다." : failureText(error)}
          subtitle={error instanceof ApiFailure && error.status === 404 ? "게시가 내려갔거나 주소가 바뀌었을 수 있습니다. 목록에서 다시 찾아 주세요." : undefined}
        />
      ) : !article ? (
        <div className="mt-4">
          <SkeletonText heading />
          <SkeletonText paragraph lineCount={6} />
        </div>
      ) : (
        <>
          <h1 className="mt-3 break-words text-2xl font-semibold">{article.title}</h1>
          <p className="mt-1 text-xs text-(--cds-text-helper)">{day(article.publishedAt)} 게시</p>
          <div className="mt-6 whitespace-pre-wrap break-words text-sm leading-7">{article.body}</div>
          <div className="mt-10 border-t border-(--cds-border-subtle-00) pt-4 text-sm text-(--cds-text-secondary)">
            해결되지 않았나요?{" "}
            <Link className="cds--link" href="/portal/tickets/new">
              요청을 등록
            </Link>
            해 주세요.
          </div>
        </>
      )}
    </article>
  );
}
