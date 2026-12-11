import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans, IBM_Plex_Sans_KR } from "next/font/google";
import "./carbon.scss";
import "./globals.css";

const plex = IBM_Plex_Sans({ subsets: ["latin"], weight: ["400", "600"], variable: "--font-plex" });
const plexKr = IBM_Plex_Sans_KR({ subsets: ["latin"], weight: ["400", "600"], variable: "--font-plex-kr" });
const plexMono = IBM_Plex_Mono({ subsets: ["latin"], weight: ["400"], variable: "--font-plex-mono" });

export const metadata: Metadata = {
  title: "unknot",
  description: "요청 접수부터 배포 확인까지 추적하는 헬프데스크",
};

// 화면마다 nonce 가 있는 CSP 를 쓰므로(src/proxy.ts) 모든 화면을 요청할 때 그린다.
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ko" className={`${plex.variable} ${plexKr.variable} ${plexMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
