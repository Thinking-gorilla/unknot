"use client";

import { Button, InlineNotification, Select, SelectItem, SkeletonText, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TextInput } from "@carbon/react";
import { useCallback, useEffect, useState } from "react";
import { api, ApiFailure, failureText, ROLE_NAMES } from "@/lib/api";
import { useTicketOptions } from "@/lib/options";
import { Empty, useAction } from "./settings-kit";

type Account = { login: string; user: { id: string; name: string } };
type Row = { key: number; login: string; userId: string };

const LOGIN = /^[A-Za-z0-9-]+$/;
let seq = 0;
const rowOf = (account?: Account): Row => ({ key: ++seq, login: account?.login ?? "", userId: account?.user.id ?? "" });

/**
 * GitHub 계정 ↔ unknot 사용자 대응(API 명세 19.5). 가져오거나 동기화한 작업 이슈의 GitHub 담당자를 작업 담당자로 옮길 때 쓴다.
 * 저장하면 목록 전체를 바꾼다. 로그인은 소문자로 저장된다.
 */
export function GithubAccounts() {
  const { staff } = useTicketOptions();
  const [saved, setSaved] = useState<Account[] | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const { run, banner } = useAction();

  const apply = useCallback((list: Account[]) => {
    setSaved(list);
    setRows(list.map(rowOf));
  }, []);
  useEffect(() => {
    api<Account[] | { items: Account[] }>("GET", "/admin/github-accounts").then(
      (list) => apply(Array.isArray(list) ? list : list.items),
      (failure) => setLoadError(failureText(failure)),
    );
  }, [apply]);

  const update = (key: number, patch: Partial<Row>) => setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const logins = rows.map((row) => row.login.trim().toLowerCase());
  const problems = rows.map((row, index) => {
    const login = logins[index];
    if (!login) return { login: "GitHub 로그인을 적어 주세요." };
    if (login.length > 100 || !LOGIN.test(login)) return { login: "영문, 숫자, 하이픈(-)만 쓸 수 있습니다." };
    if (logins.indexOf(login) !== index) return { login: "같은 로그인이 위에 있습니다." };
    if (!row.userId) return { user: "사용자를 골라 주세요." };
    if (rows.findIndex((other) => other.userId === row.userId) !== index) return { user: "이 사용자는 위에서 이미 대응했습니다." };
    return {};
  });
  const invalid = problems.some((p) => p.login || p.user);
  const changed =
    !!saved &&
    (saved.length !== rows.length || rows.some((row, index) => logins[index] !== saved[index]?.login || row.userId !== saved[index]?.user.id));
  // 지금 대응된 사용자가 담당자 목록에 없으면(비활성 등) 선택지에 남긴다.
  const people = [...staff.people, ...(saved ?? []).filter((a) => !staff.people.some((p) => p.id === a.user.id)).map((a) => ({ ...a.user, role: "" }))];

  const save = async () => {
    setBusy(true);
    await run(async () => {
      try {
        apply(await api<Account[]>("PUT", "/admin/github-accounts", { body: { items: rows.map((row, index) => ({ login: logins[index], userId: row.userId })) } }));
      } catch (failure) {
        if (failure instanceof ApiFailure && failure.fieldCode("items") === "DUPLICATE") throw new ApiFailure(422, failure.code, "같은 로그인이나 같은 사용자가 두 번 들어 있습니다.");
        if (failure instanceof ApiFailure && failure.fieldCode("items") === "NOT_ALLOWED") throw new ApiFailure(422, failure.code, "담당자·관리자가 아닌 사용자가 들어 있습니다. 목록을 다시 확인해 주세요.");
        throw failure;
      }
    }, "GitHub 계정 대응을 저장했습니다.");
    setBusy(false);
  };

  return (
    <section className="mt-10">
      <h3 className="mb-1 text-lg font-semibold">GitHub 계정 대응</h3>
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">
        작업과 연결된 GitHub 이슈의 담당자를 unknot 사용자로 옮길 때 씁니다. 대응이 없는 GitHub 계정이 담당자면 작업 담당자를 비우고 GitHub 계정 이름만 보여 줍니다. 한 사용자에 GitHub 계정 하나를 대응합니다. 저장하면 목록 전체가 바뀝니다.
      </p>
      {banner}
      {loadError ? <InlineNotification className="mb-4" kind="error" lowContrast hideCloseButton title={loadError} /> : null}
      {!saved ? (
        loadError ? null : <SkeletonText paragraph lineCount={3} />
      ) : (
        <>
          {rows.length === 0 ? (
            <Empty text="대응한 GitHub 계정이 없습니다." />
          ) : (
            <Table size="md" aria-label="GitHub 계정 대응">
              <TableHead>
                <TableRow>
                  <TableHeader>GitHub 로그인</TableHeader>
                  <TableHeader>unknot 사용자</TableHeader>
                  <TableHeader>
                    <span className="sr-only">빼기</span>
                  </TableHeader>
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.map((row, index) => (
                  <TableRow key={row.key}>
                    <TableCell className="align-top">
                      <TextInput
                        id={`gh-login-${row.key}`}
                        labelText="GitHub 로그인"
                        hideLabel
                        size="sm"
                        maxLength={100}
                        placeholder="octocat"
                        invalid={!!problems[index].login && !!row.login}
                        invalidText={problems[index].login}
                        value={row.login}
                        onChange={(e) => update(row.key, { login: e.target.value })}
                      />
                    </TableCell>
                    <TableCell className="align-top">
                      <Select
                        id={`gh-user-${row.key}`}
                        labelText="사용자"
                        hideLabel
                        size="sm"
                        invalid={!!problems[index].user && !!row.userId}
                        invalidText={problems[index].user}
                        value={row.userId}
                        onChange={(e) => update(row.key, { userId: e.target.value })}
                      >
                        <SelectItem value="" text="사용자 고르기" />
                        {people.map((person) => (
                          <SelectItem key={person.id} value={person.id} text={person.role ? `${person.name} (${ROLE_NAMES[person.role] ?? person.role})` : person.name} />
                        ))}
                      </Select>
                    </TableCell>
                    <TableCell className="align-top">
                      <Button size="sm" kind="ghost" onClick={() => setRows((current) => current.filter((r) => r.key !== row.key))}>
                        빼기
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="md" kind="tertiary" disabled={busy || rows.length >= 500} onClick={() => setRows((current) => [...current, rowOf()])}>
              줄 더하기
            </Button>
            <Button size="md" disabled={busy || !changed || invalid} onClick={() => void save()}>
              저장
            </Button>
            {changed ? (
              <Button size="md" kind="ghost" disabled={busy} onClick={() => setRows(saved.map(rowOf))}>
                되돌리기
              </Button>
            ) : null}
          </div>
          {changed && invalid ? <p className="mt-2 text-xs text-app-danger-emphasis">빈 칸이나 겹치는 값을 고쳐야 저장할 수 있습니다.</p> : null}
        </>
      )}
    </section>
  );
}
