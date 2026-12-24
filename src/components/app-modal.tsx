"use client";

// Carbon Modal 을 직접 가져오는 곳은 이 파일 하나다(eslint.config.mjs 가 다른 곳에서는 막는다).
import { Modal as CarbonModal } from "@carbon/react";
import { useEffect, type ComponentProps } from "react";
import { lastActivated } from "@/lib/last-activated";

/** 닫힌 뒤 초점을 돌려줄 수 있는 상태인지: 초점이 본문에 떨어졌거나, 닫힌 창 안에 남아 있을 때만 옮긴다. */
function focusIsLost() {
  const active = document.activeElement;
  if (!active || active === document.body) return true;
  const modal = active.closest(".cds--modal");
  return !!modal && !modal.classList.contains("is-visible");
}

/**
 * 창을 열 때 누른 곳을 기억했다가, 닫히면(open 이 false 가 되거나 창이 사라지면) 그곳으로 초점을 돌려준다.
 * Carbon Modal 은 launcherButtonRef 를 줄 때만 초점을 돌려주고, 조건부로 그렸다 지우는 창은 그마저도 하지 않는다.
 * 돌려주지 않으면 키보드·화면 낭독기 사용자가 창을 닫을 때마다 화면 맨 위에서 다시 시작해야 한다.
 */
function useReturnFocus(open: boolean) {
  useEffect(() => {
    if (!open) return;
    const launcher = lastActivated();
    return () => {
      // Carbon 이 닫힘 처리를 마친 뒤에 옮긴다. 그 사이 다른 창이 열려 초점을 가져갔으면 건드리지 않는다.
      setTimeout(() => {
        if (launcher?.isConnected && focusIsLost()) launcher.focus();
      });
    };
  }, [open]);
}

/** 앱의 모달. Carbon Modal 과 쓰는 법이 같고, 닫히면 초점을 연 곳으로 돌려준다. */
export function Modal(props: ComponentProps<typeof CarbonModal>) {
  useReturnFocus(props.open ?? false);
  return <CarbonModal {...props} />;
}
