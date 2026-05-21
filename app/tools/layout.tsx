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
  return <>{children}</>;
}
