import type { Metadata } from "next";
import { connection } from "next/server";
import { Inter, JetBrains_Mono } from "next/font/google";
import localFont from "next/font/local";
import { AuthProvider } from "@/components/providers/AuthProvider";
import { AppLayout } from "@/components/layout/AppLayout";
import { isPostingPaused } from "@/lib/posting/maintenance";
import { isPlatformDegraded } from "@/lib/posting/platform-degraded";
import { youtubeDirectRolloutMode } from "@/lib/providers/youtube-rollout";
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
// Mono: technical strings only: raw IDs, keys, code, keyboard shortcuts,
// file paths. Never metric values, timestamps, handles, labels or card
// stats; those are Inter, with numbers in `.nums` (owner 2026-11-04, see
// DESIGN.md § Type). `font-mono` and `var(--font-geist-mono)` resolve here.
const jetbrainsMono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono" });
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

// Sloop Script Bold Two — the script accent. Owner, 2026-09-03, on the
// statement section under the hero: *"the word 'film' should be blue and
// should be in the Sloop BD font"*. Exposed as `font-script`; ONE word per
// heading, never body. Same licensing caveat as the PP faces above: the file
// came from the owner's machine (~/Library/Fonts), and a web licence has to be
// confirmed before it ships on the public site.
const scriptAccent = localFont({
  variable: "--font-script",
  display: "swap",
  src: [{ path: "../lib/fonts/sloop/SloopScriptBoldTwo.ttf", weight: "700", style: "normal" }],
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
  // Middleware issues a fresh nonce-based CSP for every document request.
  // Prerendered HTML has no request nonce, so strict-dynamic blocks Next's
  // scripts and client-gated pages stay blank. Render every page at request
  // time so Next stamps its scripts with the nonce from the forwarded CSP.
  await connection();

  return (
    <html lang="en" className={`light ${inter.variable} ${jetbrainsMono.variable} ${displaySerif.variable} ${pixelSerif.variable} ${scriptAccent.variable}`} suppressHydrationWarning>
      <body className={`${inter.variable} ${jetbrainsMono.variable} ${displaySerif.variable} ${pixelSerif.variable} ${scriptAccent.variable} antialiased`} suppressHydrationWarning>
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
                  youtubeDirectRollout={youtubeDirectRolloutMode() !== "off"}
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
