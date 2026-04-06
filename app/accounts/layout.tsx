import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Accounts",
  robots: { index: false, follow: false },
};

export default function AccountsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
