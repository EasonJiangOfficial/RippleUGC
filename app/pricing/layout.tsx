import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Pricing",
  description:
    "Simple, transparent pricing for UGC creators. Start free, upgrade when you grow. Schedule and auto-post videos to Instagram and TikTok.",
  alternates: {
    canonical: "https://rippleugc.com/pricing",
  },
  openGraph: {
    title: "Pricing - RippleUGC",
    description:
      "Simple, transparent pricing for UGC creators. Start free, upgrade when you grow. Schedule and auto-post videos to Instagram and TikTok.",
    url: "https://rippleugc.com/pricing",
  },
};

export default function PricingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
