export const OPS_AUTOMATION_TRIGGERS = ["sla_unassigned", "ready_for_qa"] as const;

export const OPS_AUTOMATION_LABELS = {
  sla_unassigned: "SLA 임박 및 미배정 → 담당 직원 알림",
  ready_for_qa: "연결된 작업 완료 → QA 요청",
} satisfies Record<(typeof OPS_AUTOMATION_TRIGGERS)[number], string>;
