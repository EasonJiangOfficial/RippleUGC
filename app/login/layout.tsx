import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Sign In — RippleUGC",
  description:
    "Log in to your RippleUGC account to schedule and auto-post videos to Instagram and TikTok.",
};

export default function LoginLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
