import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Finances",
  robots: { index: false, follow: false },
};

export default function FinancesLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
