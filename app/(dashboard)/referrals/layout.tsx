import { Metadata } from "next";
import { notFound } from "next/navigation";
import { isReferralProgramActive } from "@/lib/referral/settings";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";

/**
 * Per-user route — never prerendered.
 *
 * This layout reads the admin referral toggle out of Postgres
 * (`isReferralProgramActive()` -> `referralProgramSettings.upsert`) and then the
 * signed-in creator's onboarding roadmap. Both are request-scoped. Without this
 * marker Next prerenders /referrals during `next build`, so the DB read runs at
 * BUILD time: on Vercel Preview (which deliberately has no `DATABASE_URL`) the
 * build fails outright, and on Production it "succeeds" only by querying the
 * live database from a build box. Neither is acceptable.
 *
 * Note the DB read happens BEFORE any dynamic API (`cookies()` via
 * `getServerSession`), so Next never gets the chance to bail out to dynamic on
 * its own — the marker is what makes it correct.
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Referrals",
  robots: { index: false, follow: false },
};

export default async function ReferralsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (!(await isReferralProgramActive())) notFound();
  await redirectIfCreatorNavLocked("/referrals");
  return <>{children}</>;
}
