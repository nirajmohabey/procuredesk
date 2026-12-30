import type { Metadata } from "next";
import { DemoMetrics } from "../components/demo-metrics";
import "./globals.css";

export const metadata: Metadata = {
  verification: { google: "u6xYF-j2ilDM_-u_vj0vi9k3xxQayVV69THKGH5o2hA" },
  icons: { icon: "/favicon.svg" },
  title: "ProcureDesk — thoughtful purchases, confident decisions",
  description: "A clear, reliable purchasing workspace. Request what your team needs, approve within budget, and follow every purchase through delivery.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}<DemoMetrics /></body></html>;
}
