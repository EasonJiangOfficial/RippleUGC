import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Brand Sign Up",
  description:
    "Create a RippleUGC brand account to launch UGC campaigns, connect with creators, and track content performance.",
  alternates: {
    canonical: "https://rippleugc.com/register/brand",
  },
  robots: {
    index: false,
    follow: true,
  },
};

export default function BrandRegisterLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
