import { Metadata } from "next";

export const metadata: Metadata = {
  title: "UGC Deals",
  robots: { index: false, follow: false },
};

export default function CampaignsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
