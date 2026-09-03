import { headers } from "next/headers";
import { MONTHLY_LIST_PRICE } from "@/lib/pricing-display";

/**
 * SoftwareApplication structured data for the marketing site.
 *
 * ⚠️ THIS MUST NOT BE RENDERED FROM THE ROOT LAYOUT.
 *
 * It reads the CSP nonce from the request headers, and `headers()` opts its
 * whole render tree into dynamic rendering. In the root layout that is EVERY
 * route: a build measured 794 routes `ƒ Dynamic` against exactly 1 `○ Static`,
 * including `/terms` and `/privacy`, which fetch nothing at all. It also
 * silently defeated `export const revalidate = 300` on `app/portfolio/[slug]`
 * and left the `revalidatePath()` call in lib/marketplace/profile.ts inert,
 * because nothing was ever cached for it to invalidate.
 *
 * Mount it ONLY on public marketing pages that are dynamic anyway. Describing
 * the product on `/dashboard` was wrong for SEO regardless — this markup
 * belongs on the pages a search engine indexes.
 *
 * The nonce is required because the CSP uses `script-src 'strict-dynamic'`,
 * which blocks an inline script that does not carry it.
 */
export async function ProductJsonLd() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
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
          // ⚠️ READ FROM `MONTHLY_LIST_PRICE`, NEVER HAND-TYPED. A stale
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
  );
}
