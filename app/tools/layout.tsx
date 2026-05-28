import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Tools",
  description:
    "Creator tools for your UGC business — build a portfolio site, warm up new accounts, and more.",
  robots: { index: false, follow: false },
};

export default function ToolsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // All logged-in users can see the Tools hub. Individual tools handle their
  // own access gates; pro-gated tools show a locked state with an upgrade CTA
  // rather than redirecting away.
  return <>{children}</>;
}
