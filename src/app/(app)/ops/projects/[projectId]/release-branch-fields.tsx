"use client";

import { TextInput } from "@carbon/react";
import { ApiFailure, fieldText } from "@/lib/api";
import type { ReleaseBranches } from "@/lib/release-plans";

export const EMPTY_RELEASE_BRANCHES: ReleaseBranches = { dev: "", stage: "", prod: "" };

export function ReleaseBranchFields({ prefix, value, onChange, failure, optional = false, disabled = false }: {
  prefix: string;
  value: ReleaseBranches;
  onChange(value: ReleaseBranches): void;
  failure: unknown;
  optional?: boolean;
  disabled?: boolean;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-semibold">배포 환경 브랜치{optional ? " (선택)" : ""}</legend>
      {optional ? <p className="mb-3 text-sm text-(--cds-text-secondary)">릴리스를 관리하려면 GitHub에 있는 브랜치 이름 세 개를 입력하세요.</p> : null}
      <div className="grid gap-3 sm:grid-cols-3">
        {(["dev", "stage", "prod"] as const).map((environment) => {
          const code = failure instanceof ApiFailure ? failure.fieldCode(`releaseBranches.${environment}`) : undefined;
          return (
            <TextInput
              key={environment}
              id={`${prefix}-${environment}`}
              labelText={environment}
              placeholder={environment}
              maxLength={255}
              value={value[environment]}
              disabled={disabled}
              invalid={!!code}
              invalidText={code === "NOT_ALLOWED" ? "GitHub에서 이 브랜치를 찾을 수 없습니다." : code === "DUPLICATE" ? "환경마다 다른 브랜치를 입력하세요." : fieldText(code)}
              onChange={(event) => onChange({ ...value, [environment]: event.target.value })}
            />
          );
        })}
      </div>
    </fieldset>
  );
}
