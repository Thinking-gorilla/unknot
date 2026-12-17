"use client";

import { Select, SelectItem } from "@carbon/react";
import { createContext, useContext, useState, type ReactNode } from "react";
import { APPEARANCE_COOKIE, APPEARANCES, parseAppearance, type Appearance } from "@/lib/appearance";

const AppearanceContext = createContext<{ appearance: Appearance; changeAppearance: (value: string) => void } | null>(null);

export function AppearanceProvider({ initialAppearance, children }: { initialAppearance: Appearance; children: ReactNode }) {
  const [appearance, setAppearance] = useState(initialAppearance);

  function changeAppearance(value: string) {
    const next = parseAppearance(value);
    const secure = window.location.protocol === "https:" ? "; secure" : "";
    document.cookie = `${APPEARANCE_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax${secure}`;
    document.documentElement.dataset.appearance = next;
    setAppearance(next);
  }

  return <AppearanceContext.Provider value={{ appearance, changeAppearance }}>{children}</AppearanceContext.Provider>;
}

export function AppearanceSelect() {
  const settings = useContext(AppearanceContext);
  if (!settings) throw new Error("AppearanceSelect requires AppearanceProvider");

  return (
    <Select
      id="appearance"
      labelText="화면 테마"
      helperText="이 브라우저에 저장됩니다. 시스템 설정 사용을 고르면 기기의 화면 모드를 따릅니다."
      value={settings.appearance}
      onChange={(event) => settings.changeAppearance(event.target.value)}
    >
      {APPEARANCES.map(({ value, label }) => <SelectItem key={value} value={value} text={label} />)}
    </Select>
  );
}
