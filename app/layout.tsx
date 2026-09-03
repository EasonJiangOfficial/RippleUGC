import type { Metadata } from "next";
import { Anton, Inter, JetBrains_Mono } from "next/font/google";
import localFont from "next/font/local";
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

/**
 * ANTON — the block face, and the ONLY thing that uses it is the landing
 * page's word-stack section (`components/landing/WordStack.tsx`).
 *
 * Owner, 2026-09-03, with a reference of ultra-condensed Druk-style display
 * type: *"the words should be huge and all caps bold like this"*. Inter Black
 * cannot get there — it is a text face and its widest weight is still upright
 * and open. Anton is the closest free match to that reference: tall, narrow,
 * almost no counter, one weight, built to be set at display sizes in caps.
 *
 * ⚠️ ONE WEIGHT, AND THAT IS THE FACE, NOT AN OMISSION. Anton ships 400 only.
 * `font-block` therefore never takes a `font-bold`; asking for one gets a
 * synthesised smear. Every call site sets the SIZE and lets the face be heavy.
 *
 * ⛔ CAPS ONLY. Its lowercase exists but the reference is caps, its counters
 * close up badly at text sizes, and it has no italic. It is not a body face
 * and must not become one: `tailwind.config.ts` exposes it as the opt-in
 * `font-block`, never in the `sans` stack.
 */
const anton = Anton({
  subsets: ["latin"],
  weight: "400",
  variable: "--font-block",
  display: "swap",
});
// PP Editorial New — the serif the owner pointed at on newformcap.com
// (2026-09-03: "I like their serif font, use that instead"). Licensed files in
// lib/fonts/pp/ — NOT app/fonts/: the middleware matcher treats app/<static dir>
// as ungated, and a guard test refuses any app/ directory named like one. Regular/Italic carry the display work; Ultralight and Ultrabold
// are there for when a weight is asked for. Every consumer reads `--font-display`.
const displaySerif = localFont({
  variable: "--font-display",
  display: "swap",
  src: [
    { path: "../lib/fonts/pp/PPEditorialNew-Ultralight.otf", weight: "200", style: "normal" },
    { path: "../lib/fonts/pp/PPEditorialNew-UltralightItalic.otf", weight: "200", style: "italic" },
    { path: "../lib/fonts/pp/PPEditorialNew-Regular.otf", weight: "400", style: "normal" },
    { path: "../lib/fonts/pp/PPEditorialNew-Italic.otf", weight: "400", style: "italic" },
    { path: "../lib/fonts/pp/PPEditorialNew-Ultrabold.otf", weight: "800", style: "normal" },
    { path: "../lib/fonts/pp/PPEditorialNew-UltraboldItalic.otf", weight: "800", style: "italic" },
  ],
});
// PP Mondwest — the pixel serif from the same site ("I also really like this
// pixelated font"). Exposed as `font-pixel`; where it is used is the owner's
// call per surface, so nothing reads it by default.
const pixelSerif = localFont({
  variable: "--font-pixel",
  display: "swap",
  src: [{ path: "../lib/fonts/pp/PPMondwest-Regular.otf", weight: "400", style: "normal" }],
});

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
    <html lang="en" className={`light ${inter.variable} ${anton.variable} ${jetbrainsMono.variable} ${displaySerif.variable} ${pixelSerif.variable}`} suppressHydrationWarning>
      <body className={`${inter.variable} ${jetbrainsMono.variable} ${displaySerif.variable} ${pixelSerif.variable} antialiased`} suppressHydrationWarning>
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
