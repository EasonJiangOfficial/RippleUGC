import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "UGC Portfolio Maker - RippleUGC",
  description:
    "Generate a bespoke, AI-built portfolio website for your UGC creator brand in minutes. Free 3-day preview, then keep it forever for a one-time $50.",
  alternates: { canonical: "https://rippleugc.com/portfolio-maker" },
  openGraph: {
    title: "UGC Portfolio Maker - RippleUGC",
    description:
      "Generate a bespoke, AI-built portfolio website for your UGC creator brand in minutes.",
    url: "https://rippleugc.com/portfolio-maker",
  },
};

export default function PortfolioMakerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // No min-h-screen / background wrapper here: this route is a hybrid page.
  // Anonymous visitors get the global background from <body>; authenticated
  // creators render inside the app shell (AppLayout), which already supplies
  // the page chrome. A fixed-height wrapper would double up in the latter.
  return <div className="text-[var(--foreground)]">{children}</div>;
}
