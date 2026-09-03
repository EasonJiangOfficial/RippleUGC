import type { Metadata } from "next";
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
  return <>{children}</>;
}
