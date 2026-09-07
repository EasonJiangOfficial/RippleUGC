/**
 * The server half of `/credits`, and it exists for exactly one reason: the page
 * itself is a client component, so there is no server render of it to stamp the
 * "How boosted versus normal UGC deals and credits work" onboarding step on
 * (renamed and moved above the deal step by the owner, 2026-09-05).
 *
 * ⛔ IT ADDS NO GATE. `/credits` is where a creator BUYS credits, which puts it
 * in the same class as `/pricing` — a surface a creator locked out of cannot
 * buy their way out of the lock from. It is deliberately absent from both
 * `NAV_RULES` and `CREATOR_GATEABLE_ROUTES`. The plan story is already told
 * where it belongs: `SidebarCredits` renders nothing at all on an unmetered
 * plan, so a LITE creator never sees the link.
 */
import type { Metadata } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { markCreditsVisited } from "@/lib/creator/credits-visit";

// Reaches Postgres per request (`@/lib/auth` -> session lookup, and the
// credits-visit write); never prerendered.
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
  // ⛳ THE ONBOARDING STEP'S ONLY SIGNAL (owner, 2026-09-05, handing over
  // `credits.mp4`). Stamped for ANY signed-in visitor, plan and all — the
  // step's plan rule lives in the roadmap builder so it can follow an upgrade.
  // See `markCreditsVisited` for why it is first-wins and never throws.
  //
  // ⚠️ THE SESSION USER, NOT THE ACTING ONE — an admin viewing as a creator is
  // not that creator reading this page.
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (userId) await markCreditsVisited(userId);

  return <>{children}</>;
}
