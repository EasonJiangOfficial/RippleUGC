/**
 * ⛔ RETIRED — OLD PORTFOLIO BUILDER (owner, 2026-08-27:
 * "comment out the whole portoflio builder code now theres a differnet ripple
 * portofolio feaure" / "commeted out for old portfolio maker").
 *
 * This file is kept, not deleted. The middleware 404s every route below while
 * PORTFOLIO_BUILDER_ENABLED is false. THE SWITCH LIVES IN
 * lib/portfolio/builder-enabled.ts — flip it to bring this back.
 */
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "UGC Portfolio Maker - RippleUGC",
  description:
    "Generate a bespoke, AI-built portfolio website for your UGC creator brand in minutes. Included free on every plan, yours to keep forever.",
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
