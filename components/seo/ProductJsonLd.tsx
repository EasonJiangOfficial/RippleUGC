import { headers } from "next/headers";
import { MONTHLY_LIST_PRICE } from "@/lib/pricing-display";

/**
 * SoftwareApplication structured data for the marketing site.
 *
 * ⚠️ THIS MUST NOT BE RENDERED FROM THE ROOT LAYOUT.
 *
 * Keep this product markup on public marketing pages for SEO. The root
 * layout separately waits for each request because the site's nonce-based CSP
 * requires request-time rendering on every page, including client-only shells.
 * Moving this component must never remove that shared security requirement.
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
