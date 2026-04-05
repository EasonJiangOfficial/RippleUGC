import type { Metadata } from "next";
import { Inter, Libre_Caslon_Display } from "next/font/google";
import { AuthProvider } from "@/components/providers/AuthProvider";
import { AppLayout } from "@/components/layout/AppLayout";
import { ThemeProvider } from "@/lib/theme-context";
import { Analytics } from "@vercel/analytics/next";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
const libreCaslon = Libre_Caslon_Display({ subsets: ["latin"], variable: "--font-display", weight: ["400"] });

export const metadata: Metadata = {
  title: "RippleUGC — Schedule & Auto-Post Videos to Instagram & TikTok",
  description:
    "RippleUGC is the all-in-one UGC creator tool. Schedule videos, auto-post to Instagram Reels & TikTok, track views & earnings, and manage campaigns — all from one dashboard.",
  keywords:
    "UGC, user generated content, instagram scheduler, tiktok scheduler, social media scheduler, auto post, reels scheduler, content creator tool, UGC creator platform",
  metadataBase: new URL("https://rippleugc.com"),
  alternates: {
    canonical: "https://rippleugc.com",
  },
  openGraph: {
    title: "RippleUGC — Schedule & Auto-Post Videos to Instagram & TikTok",
    description:
      "RippleUGC is the all-in-one UGC creator tool. Schedule videos, auto-post to Instagram Reels & TikTok, track views & earnings, and manage campaigns — all from one dashboard.",
    type: "website",
    url: "https://rippleugc.com",
    siteName: "RippleUGC",
    images: [
      {
        url: "/hero-dashboard.png",
        width: 1200,
        height: 630,
        alt: "RippleUGC dashboard showing scheduled posts across Instagram and TikTok",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "RippleUGC — Schedule & Auto-Post Videos to Instagram & TikTok",
    description:
      "Schedule videos, auto-post to Instagram Reels & TikTok, track views & earnings, and manage campaigns — all from one dashboard.",
    images: ["/hero-dashboard.png"],
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`light ${inter.variable} ${libreCaslon.variable}`} suppressHydrationWarning>
      <body className={`${inter.variable} ${libreCaslon.variable} antialiased`} suppressHydrationWarning>
        <ThemeProvider>
          <AuthProvider>
            <AppLayout>{children}</AppLayout>
            <Analytics />
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
