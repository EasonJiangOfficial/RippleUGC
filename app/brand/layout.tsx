import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Brand Portal",
  robots: { index: false, follow: false },
};

export default function BrandLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
