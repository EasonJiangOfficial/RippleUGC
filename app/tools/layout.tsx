import type { Metadata } from "next";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";

// Reaches Postgres per request (nav lock -> onboarding roadmap). Next already
// infers dynamic here because `getServerSession` reads cookies first, but that
// is accidental — reorder the guard and the DB read moves into `next build`.
// See __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";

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
