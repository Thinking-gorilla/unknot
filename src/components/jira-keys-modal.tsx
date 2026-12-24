"use client";

import { FilterableMultiSelect, InlineNotification, SkeletonText, Stack } from "@carbon/react";
import { useEffect, useState } from "react";
import { Modal } from "@/components/app-modal";
import { api, failureText } from "@/lib/api";

type Remote = { key: string; name: string };

/** 프로젝트에서 쓸 Jira 키 고르기(API 명세 26장). 관리자만 연다. */
export function JiraKeysModal({ project, onClose, onSaved }: { project: { id: string; name: string; keys: string[] }; onClose: () => void; onSaved: () => void }) {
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
