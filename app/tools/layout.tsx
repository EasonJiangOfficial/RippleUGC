import type { Metadata } from "next";
import { redirectIfNotPro } from "@/lib/plan";

export const metadata: Metadata = {
  title: "Tools",
  description:
    "Creator tools for your UGC business — build a portfolio site, warm up new accounts, and more.",
  robots: { index: false, follow: false },
};

export default async function ToolsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Pro-only — free users get redirected to /billing. PRO / ADMIN /
  // active-trial users pass through.
  await redirectIfNotPro();
  return <>{children}</>;
}
