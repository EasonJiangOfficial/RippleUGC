import { Metadata } from "next";
import { redirectIfCreatorNavLocked } from "@/lib/creator/require-onboarding-nav";

export const metadata: Metadata = {
  title: "Feedback Received",
  robots: { index: false, follow: false },
};

export default async function FeedbackReceivedLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  await redirectIfCreatorNavLocked("/dashboard/feedback");
  return <>{children}</>;
}
