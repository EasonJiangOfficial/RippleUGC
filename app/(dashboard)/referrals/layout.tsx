import { Metadata } from "next";
import { notFound } from "next/navigation";
import { isReferralProgramActive } from "@/lib/referral/settings";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";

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
