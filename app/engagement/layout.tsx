import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Engagement",
  robots: { index: false, follow: false },
};

export default function EngagementLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
