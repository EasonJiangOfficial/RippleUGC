import { Metadata } from "next";

export const metadata: Metadata = {
  title: "Verify Email",
  description:
    "Enter the 6-digit code we emailed you to finish setting up your RippleUGC account.",
  alternates: {
    canonical: "https://rippleugc.com/verify-email",
  },
  robots: {
    index: false,
    follow: true,
  },
};

export default function VerifyEmailLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
