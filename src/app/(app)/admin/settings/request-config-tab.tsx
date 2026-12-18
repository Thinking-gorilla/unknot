"use client";

import { Button, Checkbox, InlineNotification, Select, SelectItem, SkeletonText, Tag, TextInput, Toggle } from "@carbon/react";
import type { RequestFieldRule } from "@/lib/project-workspace";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useList, type Named } from "./settings-kit";
import { api, ApiFailure, CONFLICT_TEXT, EXTRA_FIELD_NAMES, failureText, isConflict, TYPE_NAMES, VISIBILITY_NAMES } from "@/lib/api";

type TypeConfig = { type: string; isActive: boolean; visibility: string; requiredFields: string[]; conditionalFields: RequestFieldRule[]; allowedFields: string[]; conditionalChoices: string[]; defaultTeam: Named | null };
type Config = { version: number; types: TypeConfig[] };
type Draft = { type: string; isActive: boolean; visibility: string; requiredFields: string[]; conditionalFields: RequestFieldRule[]; defaultTeamId: string | null };
type Team = Named & { isActive: boolean };
type Note = { kind: "success" | "error" | "warning"; text: string };

const toDraft = (config: Config): Draft[] =>
  config.types.map((t) => ({ type: t.type, isActive: t.isActive, visibility: t.visibility, requiredFields: t.requiredFields, conditionalFields: t.conditionalFields, defaultTeamId: t.defaultTeam?.id ?? null }));

const ENTRY_OF: Record<string, string> = { incident: "포털 홈의 ‘장애 신고’", improvement: "포털 홈의 ‘개선 요청’", service_request: "포털 홈의 ‘일반 문의’", bug: "요청 등록 양식의 유형 목록(홈 진입점 없음)" };

/** SCR-32 요청 양식 설정(API 명세 21.2, 코드·상태 정의서 17.1~17.3). 네 유형을 한 번에 저장한다. */
export function RequestConfigTab() {
  const teams = useList<Team>("/admin/teams");
  const [config, setConfig] = useState<Config | null>(null);
  const [draft, setDraft] = useState<Draft[]>([]);
  const [loadError, setLoadError] = useState("");
  const [note, setNote] = useState<Note | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  const load = useCallback(
    () =>
      api<Config>("GET", "/admin/config/request-forms").then(
        (next) => {
          setConfig(next);
          setDraft(toDraft(next));
        },
        (error) => setLoadError(failureText(error)),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  if (loadError) return <InlineNotification kind="error" lowContrast hideCloseButton title={loadError} />;
  if (!config) return <SkeletonText paragraph lineCount={6} />;

  const dirty = JSON.stringify(draft) !== JSON.stringify(toDraft(config));
  const change = (type: string, patch: Partial<Draft>) => {
    setSaved(false);
    setDraft((rows) => rows.map((row) => (row.type === type ? { ...row, ...patch } : row)));
  };
  const activeTeams = teams.items.filter((t) => t.isActive);

  async function save() {
    if (!config) return;
    setBusy(true);
    setNote(null);
    setFailure(null);
    try {
      const next = await api<Config>("PUT", "/admin/config/request-forms", { body: { version: config.version, types: draft } });
      setConfig(next);
      setDraft(toDraft(next));
      setSaved(true);
      setNote({ kind: "success", text: "요청 양식 설정을 저장했습니다. 지금부터 접수하는 요청에 적용됩니다." });
    } catch (error) {
      if (isConflict(error)) {
        await load();
        setNote({ kind: "warning", text: `${CONFLICT_TEXT} 고친 내용은 되돌렸습니다.` });
      } else {
        if (error instanceof ApiFailure) setFailure(error);
        setNote({
          kind: "error",
          text:
            error instanceof ApiFailure && error.fieldCode("defaultTeamId")
              ? "기본 팀으로 고른 팀이 비활성이거나 없습니다. 활성 팀을 고르세요."
              : error instanceof ApiFailure && error.fieldCode("requiredFields")
                ? "받지 않는 항목을 필수로 고를 수 없습니다."
                : failureText(error),
        });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-5xl">
      <p className="mb-4 text-sm text-(--cds-text-secondary)">
        요청 유형마다 받을지, 누구에게 보일지, 어떤 추가 항목을 필수로 받을지와 기본 담당 팀을 정합니다. 제목과 내용은 모든 유형에 필요하고, 공개 양식에는 연락 이메일이 더해집니다. 직원은 꺼진 유형도 직접 접수하고 재분류할 때
        쓸 수 있습니다.
      </p>
      {note ? <InlineNotification className="mb-4" kind={note.kind} lowContrast title={note.text} role={note.kind === "error" ? "alert" : "status"} onCloseButtonClick={() => setNote(null)} /> : null}
      <div className="flex flex-col gap-4">
        {draft.map((row) => {
          const meta = config.types.find((t) => t.type === row.type)!;
          const inactiveTeam = meta.defaultTeam && !activeTeams.some((t) => t.id === meta.defaultTeam!.id) ? meta.defaultTeam : null;
          return (
            <section key={row.type} className="border border-(--cds-border-subtle-00) p-4" aria-labelledby={`rc-${row.type}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 id={`rc-${row.type}`} className="text-base font-semibold">
                    {TYPE_NAMES[row.type] ?? row.type}
                  </h2>
                  <p className="text-xs text-(--cds-text-helper)">고객 화면 위치: {ENTRY_OF[row.type]}</p>
                </div>
                <Toggle id={`rc-active-${row.type}`} size="sm" labelText="접수 받기" labelA="끔" labelB="켬" toggled={row.isActive} onToggle={(on) => change(row.type, { isActive: on })} />
              </div>
              <div className="mt-4 grid gap-4 md:grid-cols-3">
                <Select id={`rc-visibility-${row.type}`} labelText="공개 범위" size="md" disabled={!row.isActive} value={row.visibility} onChange={(e) => change(row.type, { visibility: e.target.value })}>
                  {Object.entries(VISIBILITY_NAMES).map(([value, text]) => (
                    <SelectItem key={value} value={value} text={text} />
                  ))}
                </Select>
                <fieldset>
                  <legend className="cds--label">필수 항목</legend>
                  {meta.allowedFields.length === 0 ? (
                    <p className="text-sm text-(--cds-text-secondary)">{row.type === "service_request" ? "추가 항목이 없습니다. 요청 종류는 늘 필수입니다." : "추가 항목이 없습니다. 제목과 내용만 받습니다."}</p>
                  ) : (
                    meta.allowedFields.map((field) => (
                      <Checkbox
                        key={field}
                        id={`rc-required-${row.type}-${field}`}
                        labelText={EXTRA_FIELD_NAMES[field] ?? field}
                        checked={row.requiredFields.includes(field)}
                        onChange={(_, { checked }) =>
                          change(row.type, { requiredFields: checked ? meta.allowedFields.filter((f) => f === field || row.requiredFields.includes(f)) : row.requiredFields.filter((f) => f !== field) })
                        }
                      />
                    ))
                  )}
                </fieldset>
                <Select
                  id={`rc-team-${row.type}`}
                  labelText="기본 담당 팀"
                  helperText="프로젝트별 기본 배정이 있으면 그쪽이 먼저입니다."
                  size="md"
                  value={row.defaultTeamId ?? ""}
                  invalid={!!failure?.fieldCode("defaultTeamId") && !!row.defaultTeamId && !activeTeams.some((t) => t.id === row.defaultTeamId)}
                  invalidText="활성 팀을 고르세요."
                  onChange={(e) => change(row.type, { defaultTeamId: e.target.value || null })}
                >
                  <SelectItem value="" text="없음 (미배정으로 접수)" />
                  {activeTeams.map((team) => (
                    <SelectItem key={team.id} value={team.id} text={team.name} />
                  ))}
                  {inactiveTeam ? <SelectItem value={inactiveTeam.id} text={`${inactiveTeam.name} (비활성)`} /> : null}
                </Select>
              </div>
              {meta.conditionalChoices.length >= 2 ? (
                <fieldset className="mt-4 space-y-3">
                  <legend className="text-sm font-semibold">조건부 필수 항목</legend>
                  {row.conditionalFields.map((rule, index) => {
                    const id = `${row.type}-condition-${index}`;
                    const update = (patch: Partial<RequestFieldRule>) => change(row.type, { conditionalFields: row.conditionalFields.map((item, i) => i === index ? { ...item, ...patch } : item) });
                    const fieldOptions = meta.conditionalChoices.map((field) => <SelectItem key={field} value={field} text={EXTRA_FIELD_NAMES[field] ?? field} />);
                    return <div key={id} className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
                      <Select id={`${id}-source`} size="md" labelText="기준 항목" value={rule.whenField} onChange={(e) => update({ whenField: e.target.value })}>{fieldOptions}</Select>
                      <TextInput id={`${id}-equals`} size="md" labelText="입력값이 다음과 같으면" value={rule.equals} maxLength={100} onChange={(e) => update({ equals: e.target.value })} />
                      <Select id={`${id}-target`} size="md" labelText="필수로 표시할 항목" value={rule.field} onChange={(e) => update({ field: e.target.value })}>{fieldOptions}</Select>
                      <Button kind="ghost" size="md" onClick={() => change(row.type, { conditionalFields: row.conditionalFields.filter((_, i) => i !== index) })}>삭제</Button>
                    </div>;
                  })}
                  <Button kind="tertiary" size="sm" disabled={row.conditionalFields.length >= 10} onClick={() => change(row.type, { conditionalFields: [...row.conditionalFields, { whenField: meta.conditionalChoices[0], field: meta.conditionalChoices[1], equals: "" }] })}>조건 추가</Button>
                </fieldset>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-1">
                {!row.isActive ? (
                  <Tag size="sm" type="gray">
                    고객 접수 꺼짐
                  </Tag>
                ) : row.visibility === "staff" ? (
                  <Tag size="sm" type="warm-gray">
                    고객에게 보이지 않음
                  </Tag>
                ) : (
                  <Tag size="sm" type={row.visibility === "public" ? "teal" : "blue"}>
                    {row.visibility === "public" ? "포털·공개 양식에서 접수" : "로그인 포털에서만 접수"}
                  </Tag>
                )}
              </div>
            </section>
          );
        })}
      </div>
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <Button size="md" disabled={!dirty || busy || draft.some((row) => row.conditionalFields.some((rule) => !rule.equals.trim()))} onClick={() => void save()}>
          {busy ? "저장하는 중…" : "양식 설정 저장"}
        </Button>
        <Button
          size="md"
          kind="ghost"
          disabled={!dirty || busy}
          onClick={() => {
            setDraft(toDraft(config));
            setNote(null);
          }}
        >
          고친 내용 되돌리기
        </Button>
        {saved || !dirty ? (
          <span className="text-sm">
            <Link className="cds--link" href="/portal/tickets" target="_blank">
              고객 양식 미리 보기
            </Link>
            <span className="ml-2 text-xs text-(--cds-text-helper)">관리자 계정에는 모든 유형이 보입니다. 고객에게 보이는 모습은 고객 계정으로 확인하세요.</span>
          </span>
        ) : null}
      </div>
      <p className="mt-4 text-xs text-(--cds-text-helper)">설정 버전 {config.version} · 저장하는 사이 다른 관리자가 먼저 바꾸면 최신 설정을 다시 불러옵니다.</p>
    </div>
  );
}
