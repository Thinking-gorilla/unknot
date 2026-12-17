export const APPEARANCE_COOKIE = "unknot_appearance";

export const APPEARANCES = [
  { value: "system", label: "시스템 설정 사용" },
  { value: "light", label: "라이트 모드" },
  { value: "dark", label: "다크 모드" },
] as const;

export type Appearance = (typeof APPEARANCES)[number]["value"];

export function parseAppearance(value: string | undefined): Appearance {
  return APPEARANCES.find((appearance) => appearance.value === value)?.value ?? "system";
}
