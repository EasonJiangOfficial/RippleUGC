import { notFound } from "next/navigation";
import { Geist_Mono } from "next/font/google";
import { DesignLanguageClient } from "./DesignLanguageClient";
import { readHarnessPalette } from "./palette";

/**
 * RIPPLE V2 — the living design-language page.
 *
 * Renders the proposed visual language itself: palette (both themes), type
 * scale, grid, every core component in its new form, the signal motif
 * (the ripple, cross-sectioned), and the graticule rules. The written spec
 * lives at `docs/design/ripple-v2-visual-spec.md`; this page is the seeable
 * version.
 *
 * Route-scoped like app/fable/layout.tsx: fonts and CSS live on `.dl-root`
 * only, nothing leaks into the product. Inter comes from the root layout
 * (`--font-inter`); Geist Mono is loaded here via next/font (self-hosted at
 * build — no runtime CDN, no new dependency).
 *
 * Gated out of production builds, like every harness surface.
 */

const geistMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--dl-font-mono",
  weight: ["400", "500"],
});

export const metadata = {
  title: "Ripple V2 — visual language",
};

export default async function DesignLanguagePage({
  searchParams,
}: {
  searchParams: Promise<{ theme?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const { theme } = await searchParams;
  /* The palette is PARSED out of app/globals.css here, on the server, and
     handed to the client render. The page used to keep its own copy of every
     hex and every contrast ratio, which is how it ended up advertising the
     cool grey ground for a whole release after the tokens had moved to warm
     bone. See ./palette.ts. */
  const palette = readHarnessPalette();
  return (
    <div className={geistMono.variable}>
      <DesignLanguageClient
        initialTheme={theme === "dark" ? "dark" : "light"}
        palette={palette}
      />
    </div>
  );
}
