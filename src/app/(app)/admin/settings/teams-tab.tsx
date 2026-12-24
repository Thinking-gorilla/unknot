"use client";

import { Button, Checkbox, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tag, TextInput } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useState } from "react";
import { api, ROLE_NAMES } from "@/lib/api";
import { ListStatus, Toolbar, useAction, useList, useUsersByRole, type Named } from "./settings-kit";
import type { User } from "./users-tab";

// ── 팀 ──────────────────────────────────────────────────────────

export type Team = Named & { isActive: boolean; members: Named[] };

const STAFF_ROLES = ["admin", "agent"] as const;

/** 팀을 바꿀 수 있는 직원(관리자·담당자, 서비스 계정 제외). 서버에서 역할로 걸러 끝까지 읽는다. */
function useStaffUsers() {
  const users = useUsersByRole<User>(STAFF_ROLES);
  return { ...users, items: users.items.filter((user) => !user.isServiceAccount) };
}

export function TeamsTab() {
  const list = useList<Team>("/admin/teams");
  const staffList = useStaffUsers();
  const staff = staffList.items;
  const { run, banner, problem, busy } = useAction();
  const [name, setName] = useState("");
  const [rename, setRename] = useState<{ team: Team; name: string } | null>(null);
  const [members, setMembers] = useState<{ team: Team; ids: string[] } | null>(null);
  // 지금 구성원은 비활성이 되었어도 목록에 남겨 뺄 수 있게 한다.
  const choices = members ? [...staff.filter((u) => u.status === "active").map((u) => ({ id: u.id, name: u.name, role: u.role })), ...members.team.members.filter((m) => !staff.some((u) => u.id === m.id && u.status === "active")).map((m) => ({ ...m, role: "" }))] : [];
  return (
    <>
      {rename || members ? null : banner}
      <p className="mb-4 max-w-3xl text-sm text-(--cds-text-secondary)">팀은 티켓을 나눠 맡는 단위입니다. 담당자는 팀 구성원 중에서 고릅니다. 팀을 비활성으로 바꿔도 이미 그 팀에 있는 티켓은 그대로 두고, 새 배정에서만 고를 수 없습니다.</p>
      <Toolbar>
        <div className="w-72">
          <TextInput id="team-name" labelText="새 팀 이름" size="md" maxLength={50} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button
          size="md"
          disabled={!name.trim() || busy}
          onClick={async () => {
            if (await run(() => api("POST", "/admin/teams", { body: { name: name.trim() } }), "팀을 만들었습니다. 구성원을 정하세요.")) {
              setName("");
              void list.reload();
            }
          }}
        >
          추가
        </Button>
      </Toolbar>
      <ListStatus list={list} empty="팀이 없습니다. 팀을 만들면 기본 배정 규칙과 티켓 배정에서 고를 수 있습니다." />
      {list.items.length ? (
        <Table size="md" aria-label="팀">
          <TableHead>
            <TableRow>
              <TableHeader>이름</TableHeader>
              <TableHeader>구성원</TableHeader>
              <TableHeader>상태</TableHeader>
              <TableHeader className="relative"><span className="sr-only">동작</span></TableHeader>
            </TableRow>
          </TableHead>
          <TableBody>
            {list.items.map((team) => (
              <TableRow key={team.id}>
                <TableCell>{team.name}</TableCell>
                <TableCell>{team.members.map((m) => m.name).join(", ") || <span className="text-(--cds-text-helper)">없음</span>}</TableCell>
                <TableCell>
                  <Tag type={team.isActive ? "green" : "gray"} size="sm">
                    {team.isActive ? "활성" : "비활성"}
                  </Tag>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  <Button kind="ghost" size="sm" onClick={() => setMembers({ team, ids: team.members.map((m) => m.id) })}>
                    구성원
                  </Button>
                  <Button kind="ghost" size="sm" onClick={() => setRename({ team, name: team.name })}>
                    이름 바꾸기
                  </Button>
                  <Button
                    kind="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={async () => (await run(() => api("PATCH", `/admin/teams/${team.id}`, { body: { isActive: !team.isActive } }), team.isActive ? "비활성으로 바꿨습니다. 새 배정에서 고를 수 없습니다." : "다시 활성으로 바꿨습니다.")) && void list.reload()}
                  >
                    {team.isActive ? "비활성" : "활성"}
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
      <Modal
        open={!!rename}
        modalHeading="팀 이름 바꾸기"
        primaryButtonText="저장"
        secondaryButtonText="취소"
        primaryButtonDisabled={!rename?.name.trim() || busy}
        onRequestClose={() => setRename(null)}
        onRequestSubmit={async () => {
          if (!rename) return;
          if (await run(() => api("PATCH", `/admin/teams/${rename.team.id}`, { body: { name: rename.name.trim() } }), "팀 이름을 바꿨습니다.")) {
            setRename(null);
            void list.reload();
          }
        }}
      >
        {rename ? (
          <>
            {problem}
            <TextInput id="team-rename" labelText="이름" maxLength={50} value={rename.name} onChange={(e) => setRename({ ...rename, name: e.target.value })} />
          </>
        ) : null}
      </Modal>
      <Modal
        open={!!members}
        modalHeading={`${members?.team.name ?? ""} 구성원`}
        primaryButtonText="저장"
        secondaryButtonText="취소"
        primaryButtonDisabled={busy || !staffList.loaded}
        onRequestClose={() => setMembers(null)}
        onRequestSubmit={async () => {
          if (!members) return;
          if (await run(() => api("PUT", `/admin/teams/${members.team.id}/members`, { body: { userIds: members.ids } }), "구성원을 저장했습니다.")) {
            setMembers(null);
            void list.reload();
          }
        }}
      >
        {members ? (
          <>
            {problem}
            <ListStatus list={staffList} />
            <fieldset>
            <legend className="cds--label">관리자와 담당자 중에서 고릅니다.</legend>
            {choices.map((person) => (
              <Checkbox
                key={person.id}
                id={`team-member-${person.id}`}
                labelText={person.role ? `${person.name} · ${ROLE_NAMES[person.role]}` : `${person.name} (비활성)`}
                checked={members.ids.includes(person.id)}
                onChange={(_e, { checked }) => setMembers({ ...members, ids: checked ? [...members.ids, person.id] : members.ids.filter((id) => id !== person.id) })}
              />
            ))}
            </fieldset>
          </>
        ) : null}
      </Modal>
    </>
  );
}
