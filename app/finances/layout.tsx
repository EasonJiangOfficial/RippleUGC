import { Metadata } from "next";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";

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
  return <>{children}</>;
}
