import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Instrument_Serif } from "next/font/google";
import { AuthProvider } from "@/components/providers/AuthProvider";
import { AppLayout } from "@/components/layout/AppLayout";
import { isPostingPaused } from "@/lib/posting/maintenance";
import { isPlatformDegraded } from "@/lib/posting/platform-degraded";
import { PostingPausedProvider } from "@/components/PostingPausedGate";
import { ThemeProvider } from "@/lib/theme-context";
import { MotionProvider } from "@/components/providers/MotionProvider";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import "./globals.css";

// No `weight` on Inter on purpose: next/font then loads the VARIABLE face,
// which is what makes the 510/538/590 weights the design language is built
// on real weights rather than synthesised bold. See tailwind.config fontWeight.
const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });
// Mono is for IDs, keyboard shortcuts, technical metadata and metric
// readouts only (RIPPLE-LINEAR-SPEC §3). `font-mono` (128 call sites) and
// the two workspace charts' `var(--font-geist-mono)` both resolve here.
const jetbrainsMono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono" });
// Instrument Serif is the closest free match to PP Editorial New, the serif the
// owner pointed at on newformcap.com (2026-09-03: "I like their serif font, use
// that instead"). Editorial New itself is a paid Pangram Pangram licence; swap
// the family here once it is bought — every consumer reads `--font-display`.
const displaySerif = Instrument_Serif({ subsets: ["latin"], variable: "--font-display", weight: ["400"], style: ["normal", "italic"] });

export const metadata: Metadata = {
  title: {
    default: "RippleUGC: Schedule & Auto-Post Videos to Instagram, TikTok, YouTube & Facebook",
    template: "%s - RippleUGC",
  },
  description:
    "RippleUGC is the all-in-one UGC creator tool. Schedule videos, auto-post to Instagram, TikTok, YouTube & Facebook, track views & earnings, and manage UGC deals, all from one dashboard.",
  keywords:
    "UGC, user generated content, instagram scheduler, tiktok scheduler, social media scheduler, auto post, reels scheduler, content creator tool, UGC creator platform",
  metadataBase: new URL("https://rippleugc.com"),
  alternates: {
    canonical: "https://rippleugc.com",
  },
  icons: {
    icon: "/icon.png",
    apple: "/icon.png",
  },
  openGraph: {
    title: "RippleUGC: Schedule & Auto-Post Videos to Instagram, TikTok, YouTube & Facebook",
    description:
      "RippleUGC is the all-in-one UGC creator tool. Schedule videos, auto-post to Instagram, TikTok, YouTube & Facebook, track views & earnings, and manage UGC deals, all from one dashboard.",
    type: "website",
    url: "https://rippleugc.com",
    siteName: "RippleUGC",
    images: [
      {
        url: "/og-image-v2.png",
        width: 1200,
        height: 630,
        alt: "RippleUGC: Automate your UGC content workflow",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "RippleUGC: Schedule & Auto-Post Videos to Instagram, TikTok, YouTube & Facebook",
    description:
      "Schedule videos, auto-post to Instagram, TikTok, YouTube & Facebook, track views & earnings, and manage UGC deals, all from one dashboard.",
    images: ["/og-image-v2.png"],
  },
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`light ${inter.variable} ${jetbrainsMono.variable} ${displaySerif.variable}`} suppressHydrationWarning>
      <body className={`${inter.variable} ${jetbrainsMono.variable} ${displaySerif.variable} antialiased`} suppressHydrationWarning>
        <ThemeProvider>
          <MotionProvider>
            <AuthProvider>
              {/* Same server-read flag the shell banner uses, wrapped around the
                  tree so any publish/schedule control can gate itself with
                  `<Button requiresPosting>` instead of round-tripping to an API.
                  See components/PostingPausedGate.tsx. */}
              <PostingPausedProvider paused={isPostingPaused()}>
                <AppLayout
                  postingPaused={isPostingPaused()}
                  platformDegraded={isPlatformDegraded()}
                >
                  {children}
                </AppLayout>
              </PostingPausedProvider>
              <Analytics />
              <SpeedInsights />
            </AuthProvider>
          </MotionProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
