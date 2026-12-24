"use client";

import { Checkbox, InlineNotification, Select, SelectItem, Stack } from "@carbon/react";
import { Modal } from "@/components/app-modal";
import { useState } from "react";
import { api } from "@/lib/api";
import { useTicketOptions } from "@/lib/options";

type Member = { id: string; name: string; role: "owner" | "member" };

export function MembersEdit({ project, onClose, run, busy = false }: {
  project: { id: string; members: Member[] };
  onClose(): void;
  run: (action: () => Promise<unknown>, message: string) => Promise<boolean>;
  /** 저장을 보내는 중이면 버튼을 잠근다. */
  busy?: boolean;
}) {
  const { staff } = useTicketOptions();
  const [members, setMembers] = useState<Record<string, "owner" | "member">>(Object.fromEntries(project.members.map((m) => [m.id, m.role])));
  // 지금 구성원은 선택지에 없어도(비활성 등) 목록에 남긴다.
  const people = [...staff.people, ...project.members.filter((m) => !staff.people.some((p) => p.id === m.id)).map((m) => ({ id: m.id, name: m.name, role: "" }))];
  const hasOwner = Object.values(members).includes("owner");
  return (
    <Modal
      open
      modalHeading="구성원 편집"
      primaryButtonText="저장"
      secondaryButtonText="취소"
      primaryButtonDisabled={!hasOwner || busy}
      onRequestClose={onClose}
      onRequestSubmit={async () => {
        const body = {
          members: Object.entries(members).map(([userId, role]) => ({ userId, role })),
          expectedMembers: project.members.map(({ id, role }) => ({ userId: id, role })),
        };
        if (await run(() => api("PUT", `/projects/${project.id}/members`, { body }), "구성원을 저장했습니다.")) onClose();
      }}
    >
      <Stack gap={4}>
        <p className="text-sm">구성원은 작업과 티켓 연결, 주기 단계를 바꿀 수 있습니다. 담당자는 프로젝트 설정과 구성원, 주기 완료까지 할 수 있습니다. 담당자가 한 명 이상 있어야 합니다.</p>
        {!hasOwner ? <InlineNotification kind="warning" lowContrast hideCloseButton title="담당자를 한 명 이상 정해 주세요." /> : null}
        <ul>
          {people.map((person) => {
            const role = members[person.id];
            return (
              <li key={person.id} className="flex items-center justify-between gap-3 border-b border-(--cds-border-subtle-00) py-1">
                <Checkbox
                  id={`member-${person.id}`}
                  labelText={person.name}
                  checked={!!role}
                  onChange={(_event, { checked }) =>
                    setMembers((current) => {
                      const next = { ...current };
                      if (checked) next[person.id] = "member";
                      else delete next[person.id];
                      return next;
                    })
                  }
                />
                {role ? (
                  <div className="w-36">
                    <Select id={`member-role-${person.id}`} size="sm" labelText="역할" hideLabel value={role} onChange={(e) => setMembers((current) => ({ ...current, [person.id]: e.target.value as "owner" | "member" }))}>
                      <SelectItem value="owner" text="담당자" />
                      <SelectItem value="member" text="구성원" />
                    </Select>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </Stack>
    </Modal>
  );
}
