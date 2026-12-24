"use client";

import type { ViewMode } from "@/lib/view-mode";
import { createContext, useContext, type ReactNode } from "react";

/** 로그인한 사람 가운데 화면이 분기에 쓰는 값. 서버 틀((app)/layout)이 세션에서 읽어 내려 준다. */
export type ViewerInfo = { id: string; role: string; viewMode: ViewMode };

const ViewerContext = createContext<ViewerInfo | null>(null);

export function ViewerProvider({ viewer, children }: { viewer: ViewerInfo; children: ReactNode }) {
  return <ViewerContext.Provider value={viewer}>{children}</ViewerContext.Provider>;
}

/**
 * 지금 로그인한 사람. 서버가 이미 아는 값이라 화면에서 /auth/session 을 다시 읽지 않는다.
 * 로그인한 화면의 틀 밖에서는 null.
 */
export const useViewer = () => useContext(ViewerContext);
