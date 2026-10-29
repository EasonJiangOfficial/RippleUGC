/**
 * The server half of `/credits`. The page itself is a client component, so the
 * plan gate lives here.
 *
 * Credits buy editing, and only Pro and Max use them (owner, 2026-10-23). Every
 * account that is not credit-metered right now — LITE, FREE, an admin — is sent
 * to `/billing` instead of a page with nothing to sell them. The sidebar chip
 * is hidden for the same accounts, so this only catches a typed URL or an old
 * link.
 *
 * ⚠️ PRESENTATION, NEVER ENTITLEMENT. The packs, top-up and ledger routes
 * re-decide server-side; this redirect only keeps people off a dead page.
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireCreatorWithPlan } from "@/lib/editor/creator-session";

// Reaches Postgres per request (`requireCreatorWithPlan` -> session + user
// lookup); never prerendered.
// See __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Credits",
  robots: { index: false, follow: false },
};

export default async function CreditsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { creditMetered, error } = await requireCreatorWithPlan();
  if (error) redirect("/login");
  if (!creditMetered) redirect("/billing");

  return <>{children}</>;
}
