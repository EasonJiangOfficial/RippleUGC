import { notFound } from "next/navigation";
import { Suspense } from "react";
import { TrackingOnlyAccountsHarness } from "./TrackingOnlyAccountsHarness";

/**
 * Visual-verification harness: accounts added by username ("Tracking only",
 * provider PUBLIC_HANDLE), owner 2026-11-03.
 *
 * Top: the REAL Accounts page body (components/accounts/AccountsContent.tsx)
 * over a stubbed `window.fetch` — a tracking-only Instagram on a UGC deal, a
 * long tracking-only TikTok handle with no deal, and a login YouTube channel
 * beside them for comparison.
 *
 * Bottom: the UGC deal page's platform cards. The card frame is a stand-in
 * copy of app/campaigns/[id]/page.tsx; the row content is the REAL
 * AccountStatusIndicator and TrackingOnlyNote the page renders.
 *
 * Fixture data only, no network. Gated out of production builds.
 */
export default function TrackingOnlyAccountsHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <TrackingOnlyAccountsHarness />
    </Suspense>
  );
}
