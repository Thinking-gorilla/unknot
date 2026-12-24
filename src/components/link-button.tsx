"use client";

import { Button } from "@carbon/react";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

type ButtonLook = Pick<ComponentProps<typeof Button>, "kind" | "size" | "className" | "renderIcon">;

/**
 * 앱 안의 화면으로 가는 버튼. Carbon 버튼 모양에 next/link 로 옮겨 간다.
 * Carbon 버튼에 href 만 주면 화면 전체를 다시 불러와(틀·알림·실시간 연결이 다시 만들어진다) 느리다.
 * 파일 내려받기나 바깥 주소에는 쓰지 않는다.
 */
export function LinkButton({ href, children, ...look }: ButtonLook & { href: string; children: ReactNode }) {
  return (
    <Button as={Link} href={href} {...look}>
      {children}
    </Button>
  );
}
