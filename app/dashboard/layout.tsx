import { Metadata } from "next";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";

// Reaches Postgres per request (nav lock -> onboarding roadmap); never
// prerendered.
// See __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Analytics",
  robots: { index: false, follow: false },
};

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // ⛳ THE SERVER GUARD FOR "/dashboard", ADDED after the QA sweep found this
  // layout was metadata only. `NAV_RULES` has gated "/dashboard" on the
  // `accounts` step since the owner asked for it (*"maek the analytics page
  // gated until the peron has connected the social media accounts"*), the
  // sidebar drew the padlock, and typing the URL rendered the page. Its only
  // other enforcement was the client `focusMode` header, keyed off
  // `accounts.completed` in CODE rather than off `navRules` — so an admin who
  // re-gated /dashboard moved the padlock and nothing else.
  //
  // The invariant this restores is stated twice in
  // lib/creator/onboarding-roadmap-shared.ts: "Every gated page keeps its own
  // server-side `redirectIfCreatorNavLocked` check, which a direct URL cannot
  // bypass", beside "⚠️ THIS IS CHROME, NOT A SECURITY BOUNDARY" on the client
  // bounce.
  //
  // ⚠️ THE LAYOUT COVERS "/dashboard/portfolio" TOO, AND THAT IS HARMLESS
  // RATHER THAN A SECOND GATE: both routes are gated on the SAME step
  // (`accounts`), and app/dashboard/portfolio keeps its own call — so the
  // portfolio page is never locked by anything the analytics page is not.
  await redirectIfCreatorNavLocked("/dashboard");
  return <>{children}</>;
}
