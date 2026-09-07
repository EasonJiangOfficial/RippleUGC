import { Metadata } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";
import { markFinancesVisited } from "@/lib/creator/finances-visit";

// Reaches Postgres per request (nav lock -> onboarding roadmap); never
// prerendered. See __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Finances",
  robots: { index: false, follow: false },
};

export default async function FinancesLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await redirectIfCreatorNavLocked("/finances");

  // ⛳ THE "CHECK YOUR FINANCES" ONBOARDING STEP'S ONLY SIGNAL (owner,
  // 2026-09-05, handing over `finances.mp4`). See `markFinancesVisited`.
  //
  // ⚠️ AFTER THE NAV GUARD, and that ordering is the honesty of the step: the
  // guard can `redirect()`, which throws, so stamping above it would credit a
  // creator who was bounced straight back off the page. Same rule `/editing`
  // states for its two guards.
  //
  // ⚠️ THE SESSION USER, NOT THE ACTING ONE. Under admin "view as" the acting
  // id is the creator being inspected, and an admin opening this page is not
  // that creator checking anything out.
  //
  // ⛳ THE LAYOUT AND NOT THE PAGE because `app/finances/page.tsx` is a client
  // component — there is no server render of the page itself to hang this on,
  // and the layout is where this route's other server-side gate already lives.
  //
  // Awaited rather than fired and forgotten: an un-awaited promise in a server
  // component is not guaranteed to run to completion, and this is one indexed
  // no-op update on every visit after the first.
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (userId) await markFinancesVisited(userId);

  return <>{children}</>;
}
