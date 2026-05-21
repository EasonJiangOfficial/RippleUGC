import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Choose your plan",
  description:
    "Your free trial has ended. Choose Free or Pro to continue using RippleUGC.",
  robots: { index: false, follow: false },
};

export default function PricingDecideLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
