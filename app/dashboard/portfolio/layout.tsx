import { Metadata } from "next";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";

// Reaches Postgres per request (nav lock -> onboarding roadmap); never
// prerendered. See __tests__/no-db-at-build-time.guard.test.ts.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Portfolio",
  robots: { index: false, follow: false },
};

export default async function PortfolioLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await redirectIfCreatorNavLocked("/dashboard/portfolio");
  return <>{children}</>;
}
