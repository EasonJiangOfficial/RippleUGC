import type { Metadata } from "next";
import { headers } from "next/headers";
import { Inter, JetBrains_Mono, Libre_Caslon_Display } from "next/font/google";
import { AuthProvider } from "@/components/providers/AuthProvider";
import { AppLayout } from "@/components/layout/AppLayout";
import { isPostingPaused } from "@/lib/posting/maintenance";
import { PostingPausedProvider } from "@/components/PostingPausedGate";
import { ThemeProvider } from "@/lib/theme-context";
import { MotionProvider } from "@/components/providers/MotionProvider";
import { MONTHLY_LIST_PRICE } from "@/lib/pricing-display";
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
const libreCaslon = Libre_Caslon_Display({ subsets: ["latin"], variable: "--font-display", weight: ["400"] });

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
  // CSP nonce (audit P2-9). middleware.ts sets it on the x-nonce request
  // header; with script-src 'strict-dynamic' an inline <script> without the
  // nonce is blocked, so the JSON-LD block below must carry it.
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <html lang="en" className={`light ${inter.variable} ${jetbrainsMono.variable} ${libreCaslon.variable}`} suppressHydrationWarning>
      <body className={`${inter.variable} ${jetbrainsMono.variable} ${libreCaslon.variable} antialiased`} suppressHydrationWarning>
        <script
          type="application/ld+json"
          nonce={nonce}
          // Browsers blank the nonce content attribute after parsing, so client
          // hydration always sees "" here — the mismatch is expected and benign.
          suppressHydrationWarning
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "SoftwareApplication",
              name: "RippleUGC",
              applicationCategory: "BusinessApplication",
              operatingSystem: "Web",
              url: "https://rippleugc.com",
              description:
                "Schedule videos, auto-post to Instagram, TikTok, YouTube & Facebook, track views & earnings, and manage UGC deals.",
              // ⚠️ READ FROM `MONTHLY_LIST_PRICE`, NEVER HAND-TYPED. This tag is
              // emitted in the head of EVERY page, /pricing included, so a stale
              // figure here is a price we publish to search engines and never
              // charge. It used to say `price: "0"` and "Pro starts at $20/month"
              // long after the V2 restructure (Lite $49 / Pro $149 / Max $349).
              //
              // AggregateOffer, not Offer: three sold tiers cannot honestly
              // collapse into one `price`, and low/high is the schema.org way to
              // say "a range" without inventing a figure.
              offers: {
                "@type": "AggregateOffer",
                priceCurrency: "USD",
                lowPrice: String(MONTHLY_LIST_PRICE.lite),
                highPrice: String(MONTHLY_LIST_PRICE.max),
                offerCount: 3,
                description:
                  `Free trial available. Monthly plans: Lite $${MONTHLY_LIST_PRICE.lite}, ` +
                  `Pro $${MONTHLY_LIST_PRICE.pro}, Max $${MONTHLY_LIST_PRICE.max}.`,
              },
              aggregateRating: {
                "@type": "AggregateRating",
                ratingValue: "4.9",
                ratingCount: "120",
              },
              publisher: {
                "@type": "Organization",
                name: "RippleUGC",
                url: "https://rippleugc.com",
                logo: {
                  "@type": "ImageObject",
                  url: "https://rippleugc.com/icon.png",
                },
              },
            }),
          }}
        />
        <ThemeProvider>
          <MotionProvider>
            <AuthProvider>
              {/* Same server-read flag the shell banner uses, wrapped around the
                  tree so any publish/schedule control can gate itself with
                  `<Button requiresPosting>` instead of round-tripping to an API.
                  See components/PostingPausedGate.tsx. */}
              <PostingPausedProvider paused={isPostingPaused()}>
                <AppLayout postingPaused={isPostingPaused()}>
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
