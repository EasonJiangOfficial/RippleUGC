import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Sign In",
  description:
    "Log in to your RippleUGC account to schedule and auto-post videos to Instagram and TikTok.",
  alternates: {
    canonical: "https://rippleugc.com/login",
  },
  robots: {
    index: false,
    follow: true,
  },
  openGraph: {
    title: "Sign In - RippleUGC",
    description:
      "Log in to your RippleUGC account to schedule and auto-post videos to Instagram and TikTok.",
    url: "https://rippleugc.com/login",
  },
};

export default function LoginLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
