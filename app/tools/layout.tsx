import type { Metadata } from "next";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";

export const metadata: Metadata = {
  title: "Tools",
  description:
    "Creator tools for your UGC business: build a portfolio site and more.",
  robots: { index: false, follow: false },
};

export default async function ToolsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await redirectIfCreatorNavLocked("/tools");
  // All logged-in users can see the Tools hub. Individual tools handle their
  // own access gates; pro-gated tools show a locked state with an upgrade CTA
  // rather than redirecting away.
  return <>{children}</>;
}
