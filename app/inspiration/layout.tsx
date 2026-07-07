import type { Metadata } from "next";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";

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
