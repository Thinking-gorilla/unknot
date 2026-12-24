"use client";

import { ClickableTile, SkeletonText } from "@carbon/react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, ENTRY_NAMES } from "@/lib/api";
import { softLink } from "@/lib/navigate";

type Entry = { key: string; type?: string; subtype?: string | null };

const hrefOf = (entry: Entry) =>
  entry.key === "faq"
    ? "/portal/faq"
    : entry.key === "my_tickets"
      ? "#my-tickets"
      : `/portal/tickets/new?${new URLSearchParams({ type: entry.type ?? "", ...(entry.subtype ? { subtype: entry.subtype } : {}) })}`;

/**
 * SCR-02 포털 홈 진입점(API 명세 21.1, 코드·상태 정의서 17.1).
 * 켜져 있고 요청자에게 보이는 유형만 서버가 준다. 버그는 진입점이 없고 요청 등록 양식에서 고른다.
 * 내 티켓은 이 화면 아래 목록이라 따로 그리지 않는다.
 */
export function PortalCatalog() {
  const router = useRouter();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  useEffect(() => {
    api<{ entries: Entry[] }>("GET", "/portal/catalog").then(
      (catalog) => setEntries(catalog.entries),
      () => setEntries([{ key: "faq" }]),
    );
  }, []);
  if (!entries) return <SkeletonText paragraph lineCount={2} />;
  const requests = entries.filter((e) => e.type);
  const shown = entries.filter((e) => e.key !== "my_tickets");
  return (
    <section aria-labelledby="catalog-heading" className="mb-10">
      <h2 id="catalog-heading" className="mb-3 text-lg font-semibold">
        어떤 도움이 필요하세요?
      </h2>
      {requests.length === 0 ? <p className="mb-3 text-sm text-(--cds-text-secondary)">지금은 포털에서 새 요청을 받지 않습니다. 접수한 요청은 아래 내 티켓에서 볼 수 있습니다.</p> : null}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {shown.map((entry) => {
          const name = ENTRY_NAMES[entry.key] ?? { title: entry.key, text: "" };
          return (
            <ClickableTile key={entry.key} {...softLink(router.push, hrefOf(entry))} className="min-h-28">
              <span className="block font-semibold">{name.title}</span>
              <span className="mt-2 block text-sm text-(--cds-text-secondary)">{name.text}</span>
            </ClickableTile>
          );
        })}
      </div>
    </section>
  );
}
