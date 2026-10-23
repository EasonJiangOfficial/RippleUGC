import type { Metadata } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { markInspirationVisited } from "@/lib/creator/inspiration-visit";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";

// Reaches Postgres per request (nav lock -> onboarding roadmap); never
// prerendered. See __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Inspiration Creators",
  robots: { index: false, follow: false },
};

export default async function InspirationLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await redirectIfCreatorNavLocked("/inspiration");

  // ⛳ THE "USE THE INSPIRATION LIBRARY" STEP'S ONLY SIGNAL (owner, 2026-08-27:
  // *"use inspiration library should be a step just checking out the
  // inspriatoin library"*). See `markInspirationVisited` for why it is
  // first-wins and never throws.
  //
  // ⚠️ IT LIVES HERE, NOT IN app/inspiration/page.tsx, AND THAT MOVE IS THE
  // FIX. A layout and its page render in PARALLEL in the App Router, so the
  // guard above did not stop the page body: a creator nav-locked out of
  // /inspiration was redirected to /roadmap AND credited with the step the
  // page exists to teach. Measured on the QA lane against /finances as the
  // control — same creator, same lock, `financesVisitedAt` correctly null
  // because that route's guard and stamp share one module in this order.
  //
  // ⛔ DO NOT MOVE IT BACK INTO THE PAGE. A guard in a sibling module is not an
  // ordering at all. `redirect()` throws, so the stamp must sit BELOW it in the
  // SAME function to be behind it. Same rule /finances and /editing state.
  //
  // ⚠️ THE SESSION USER, NOT THE ACTING ONE. Under admin "view as" the acting
  // id is the creator being inspected, and an admin opening this page is not
  // that creator checking anything out.
  //
  // Awaited rather than fired and forgotten: an un-awaited promise in a server
  // component is not guaranteed to run to completion, and this is one indexed
  // no-op update on every visit after the first.
  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (userId) await markInspirationVisited(userId);

  return <>{children}</>;
}
