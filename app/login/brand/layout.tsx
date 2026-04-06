import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Brand Sign In",
  description:
    "Sign in to your RippleUGC brand account to manage UGC campaigns, creators, and content.",
  alternates: {
    canonical: "https://rippleugc.com/login/brand",
  },
};

export default function BrandLoginLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
