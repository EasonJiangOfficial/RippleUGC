import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Pricing — RippleUGC",
  description:
    "Simple, transparent pricing for UGC creators. Start free, upgrade when you grow. Schedule videos to Instagram and TikTok.",
};

export default function PricingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
