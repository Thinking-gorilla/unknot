"use client";

import { Button, Checkbox, InlineLoading, InlineNotification, Select, SelectItem, TextArea, TextInput } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useEffect, useState, type FormEvent } from "react";
import { api, ApiFailure, failureText } from "@/lib/api";
import { WORK_CHANNEL_EVENT_NAMES, WORK_CHANNEL_MODES, type ChannelOption, type WorkChannel, type WorkChannelEvent, type WorkChannelMode } from "@/lib/work-channels";

const eventOptions = Object.keys(WORK_CHANNEL_EVENT_NAMES) as WorkChannelEvent[];

function EventPicker({ id, choices, value, onChange }: {
  id: string; choices: WorkChannelEvent[]; value: WorkChannelEvent[]; onChange: (value: WorkChannelEvent[]) => void;
}) {
  return (
    <fieldset className="grid gap-1 sm:grid-cols-2">
      <legend className="mb-2 text-sm font-semibold">받을 알림</legend>
      {choices.map((kind) => (
        <Checkbox key={kind} id={`${id}-${kind}`} labelText={WORK_CHANNEL_EVENT_NAMES[kind]} checked={value.includes(kind)}
          onChange={(_, { checked }) => onChange(checked ? [...value, kind] : value.filter((item) => item !== kind))} />
      ))}
    </fieldset>
  );
}

export function ChannelForm({ channel, onClose, onSaved }: { channel?: WorkChannel; onClose: () => void; onSaved: (id: string) => void }) {
  const [name, setName] = useState(channel?.name ?? "");
  const [description, setDescription] = useState(channel?.description ?? "");
  const [scope, setScope] = useState("");
  const [scopeId, setScopeId] = useState("");
  const [events, setEvents] = useState<WorkChannelEvent[]>(channel?.events ?? []);
  const [options, setOptions] = useState<{ teams: ChannelOption[]; projects: ChannelOption[] } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (channel) return;
    let active = true;
    api<NonNullable<typeof options>>("GET", "/work-channels/options").then(
      (value) => { if (active) setOptions(value); },
      (failure) => { if (active) setError(failureText(failure)); },
    );
    return () => { active = false; };
  }, [channel]);

  async function save() {
    if (busy || !name.trim() || (!channel && scope && !scopeId)) return;
    setBusy(true);
    setError("");
    try {
      const body = { name, description, events };
      if (channel) {
        await api("PATCH", `/work-channels/${channel.id}`, { body: { action: "edit", ...body } });
        onSaved(channel.id);
      } else {
        const result = await api<{ id: string }>("POST", "/work-channels", { body: {
          ...body, teamId: scope === "team" ? scopeId : undefined, projectId: scope === "project" ? scopeId : undefined,
        } });
        onSaved(result.id);
      }
    } catch (failure) {
      setError(failure instanceof ApiFailure && failure.fieldCode("name") === "DUPLICATE" ? "같은 이름의 채널이 있습니다." : failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open modalHeading={channel ? "채널 설정" : "채널 만들기"} primaryButtonText={channel ? "저장" : "만들기"}
      secondaryButtonText="취소" primaryButtonDisabled={busy || !name.trim() || Boolean(!channel && scope && !scopeId)}
      onRequestClose={() => { if (!busy) onClose(); }} onRequestSubmit={() => void save()}>
      <div className="grid gap-4">
        {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
        <TextInput id="work-channel-name" labelText="채널 이름" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <TextArea id="work-channel-description" labelText="설명 (선택)" value={description} rows={2} maxLength={400} onChange={(e) => setDescription(e.target.value)} />
        {channel ? <p className="text-sm">공개 범위 · {channel.team?.name ?? channel.project?.name ?? "전체 담당자"}</p> : (
          <div className="grid gap-3 sm:grid-cols-2">
            <Select id="work-channel-scope" labelText="공개 범위" value={scope} onChange={(e) => { setScope(e.target.value); setScopeId(""); }}>
              <SelectItem value="" text="전체 담당자" />
              <SelectItem value="team" text="팀" />
              <SelectItem value="project" text="프로젝트" />
            </Select>
            {scope && (
              <Select id="work-channel-scope-target" labelText={scope === "team" ? "팀 선택" : "프로젝트 선택"} value={scopeId} onChange={(e) => setScopeId(e.target.value)}>
                <SelectItem value="" text="고르기" />
                {(scope === "team" ? options?.teams : options?.projects)?.map((item) => <SelectItem key={item.id} value={item.id} text={item.name} />)}
              </Select>
            )}
          </div>
        )}
        <EventPicker id="work-channel-events" choices={eventOptions} value={events} onChange={setEvents} />
      </div>
    </Modal>
  );
}

export function SubscriptionForm({ channel, onClose, onSaved }: { channel: WorkChannel; onClose: () => void; onSaved: () => void }) {
  const [mode, setMode] = useState<WorkChannelMode>(channel.subscription.mode);
  const [events, setEvents] = useState(channel.subscription.events.filter((event) => channel.events.includes(event)));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function save() {
    if (busy || (mode === "selected" && !events.length)) return;
    setBusy(true);
    setError("");
    try {
      await api("PATCH", `/work-channels/${channel.id}`, { body: { action: "subscribe", mode, events } });
      onSaved();
    } catch (failure) {
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open modalHeading="내 알림 설정" primaryButtonText="저장" secondaryButtonText="취소"
      primaryButtonDisabled={busy || (mode === "selected" && !events.length)} onRequestSubmit={() => void save()} onRequestClose={onClose}>
      <div className="grid gap-4">
        {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
        <Select id="work-channel-mode" labelText="저장 이후 받을 알림" value={mode} onChange={(e) => setMode(e.target.value as WorkChannelMode)}>
          {Object.entries(WORK_CHANNEL_MODES).map(([value, label]) => <SelectItem key={value} value={value} text={label} disabled={value === "selected" && !channel.events.length} />)}
        </Select>
        {mode === "selected" && <EventPicker id="subscribe-events" choices={channel.events} value={events} onChange={setEvents} />}
      </div>
    </Modal>
  );
}

export function ChannelComposer({ channelId, parentId, onPosted }: { channelId: string; parentId?: string; onPosted: () => void }) {
  const [body, setBody] = useState("");
  const [people, setPeople] = useState<ChannelOption[] | null>(null);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ChannelOption[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const label = parentId ? "스레드 답글" : "채널 메시지";

  useEffect(() => {
    if (!mentionOpen) return;
    let active = true;
    const params = new URLSearchParams({ q: query });
    if (parentId) params.set("parent", parentId);
    api<{ items: ChannelOption[] }>("GET", `/work-channels/${channelId}/people?${params}`).then(
      (value) => { if (active) setPeople(value.items); },
      (failure) => { if (active) { setError(failureText(failure)); setPeople([]); } },
    );
    return () => { active = false; };
  }, [channelId, parentId, mentionOpen, query]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !body.trim()) return;
    setBusy(true);
    setError("");
    try {
      await api("POST", `/work-channels/${channelId}/messages`, { body: { body, parentId, mentions: selected.map((person) => person.id) } });
      setBody("");
      setSelected([]);
      setMentionOpen(false);
      setQuery("");
      onPosted();
    } catch (failure) {
      setError(failure instanceof ApiFailure && failure.fieldCode("mentions") ? "멘션할 수 있는 사람을 다시 골라 주세요." : failureText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-3 border-t border-(--cds-border-subtle-00) bg-(--cds-layer-01) p-4">
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
      <TextArea id={parentId ? "work-channel-reply" : "work-channel-message"} labelText={label} value={body}
        rows={2} maxLength={4000} onChange={(e) => setBody(e.target.value)} placeholder={parentId ? "조치 내용이나 확인 결과를 남겨 주세요." : "팀에 공유할 내용을 적어 주세요."} />
      {selected.length > 0 && (
        <ul className="flex flex-wrap gap-1" aria-label="선택한 멘션">
          {selected.map((person) => (
            <li key={person.id}>
              <button type="button" className="rounded bg-(--cds-highlight) px-2 py-1 text-xs text-(--cds-link-secondary) hover:bg-app-info-hover"
                aria-label={`${person.name} 멘션 빼기`} onClick={() => setSelected(selected.filter((item) => item.id !== person.id))}>@{person.name} ×</button>
            </li>
          ))}
        </ul>
      )}
      {mentionOpen && (
        <div className="grid gap-2 border border-app-border bg-(--cds-background) p-3">
          <TextInput id={parentId ? "thread-mention-search" : "channel-mention-search"} labelText="멘션할 사람 찾기" value={query}
            onChange={(e) => { setPeople(null); setQuery(e.target.value); }} maxLength={50} />
          {people === null ? <InlineLoading description="담당자 찾는 중" /> : (
            <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
              {people.length === 0 && <p className="text-sm text-(--cds-text-secondary)">찾은 담당자가 없습니다.</p>}
              {people.map((person) => (
                <Button key={person.id} kind="ghost" size="sm" type="button" disabled={selected.length >= 20 || selected.some((item) => item.id === person.id)}
                  onClick={() => setSelected([...selected, person])}>@{person.name}</Button>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="flex justify-between gap-2">
        <Button kind="ghost" size="sm" type="button" aria-expanded={mentionOpen} onClick={() => setMentionOpen(!mentionOpen)}>@ 멘션</Button>
        <Button size="sm" type="submit" disabled={busy || !body.trim()}>보내기</Button>
      </div>
    </form>
  );
}
