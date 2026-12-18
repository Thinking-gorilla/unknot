import type { ReactNode } from "react";

export function ScrollableRegion({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className="app-scroll-region min-w-0 max-w-full overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--cds-focus)"
    >
      {children}
    </div>
  );
}
