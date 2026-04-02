import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Create Account — RippleUGC",
  description:
    "Sign up for RippleUGC and start scheduling videos to Instagram and TikTok for free. No credit card required.",
};

export default function RegisterLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
