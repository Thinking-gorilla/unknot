"use client";

import { BrightnessContrast } from "@carbon/icons-react";
import { IconButton, RadioButton, RadioButtonGroup, Select, SelectItem } from "@carbon/react";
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

function useAppearance() {
  const settings = useContext(AppearanceContext);
  if (!settings) throw new Error("Appearance settings require AppearanceProvider");
  return settings;
}

export function AppearanceSelect() {
  const { appearance, changeAppearance } = useAppearance();
  return (
    <Select
      id="appearance"
      labelText="화면 테마"
      helperText="이 브라우저에 저장됩니다. 시스템 설정 사용을 고르면 기기의 화면 모드를 따릅니다."
      value={appearance}
      onChange={(event) => changeAppearance(event.target.value)}
    >
      {APPEARANCES.map(({ value, label }) => <SelectItem key={value} value={value} text={label} />)}
    </Select>
  );
}

export function HeaderAppearance() {
  const { appearance, changeAppearance } = useAppearance();

  return (
    <>
      <IconButton label="화면 테마" type="button" kind="ghost" size="lg" align="bottom" className="cds--header__action" popoverTarget="app-header-appearance">
        <BrightnessContrast size={20} aria-hidden />
      </IconButton>
      <div id="app-header-appearance" className="app-header-appearance" popover="auto">
        <RadioButtonGroup
          legendText="화면 테마"
          name="header-appearance"
          orientation="vertical"
          valueSelected={appearance}
          onChange={(value) => changeAppearance(String(value))}
        >
          {APPEARANCES.map(({ value, label }) => <RadioButton key={value} id={`header-appearance-${value}`} value={value} labelText={label} />)}
        </RadioButtonGroup>
      </div>
    </>
  );
}
