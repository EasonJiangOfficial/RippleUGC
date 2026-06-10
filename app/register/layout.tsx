import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Create Account",
  description:
    "Sign up for RippleUGC and start scheduling videos to Instagram and TikTok for free. No credit card required.",
  alternates: {
    canonical: "https://rippleugc.com/register",
  },
  robots: {
    index: false,
    follow: true,
  },
  openGraph: {
    title: "Create Account - RippleUGC",
    description:
      "Sign up for RippleUGC and start scheduling videos to Instagram and TikTok for free. No credit card required.",
    url: "https://rippleugc.com/register",
  },
};

export default function RegisterLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
