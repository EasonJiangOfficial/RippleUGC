import { headers } from "next/headers";
import { PRICING } from "@/lib/pricing-display";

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
          // ⚠️ READ FROM `PRICING`, NEVER HAND-TYPED. A stale figure here is
          // a price we publish to search engines and never charge. The tiers
          // on sale are Lite, Pro and Max (owner, 2026-10-23: Lite is a sold
          // plan again).
          //
          // AggregateOffer, not Offer: three sold tiers cannot honestly
          // collapse into one `price`, and low/high is the schema.org way to
          // say "a range" without inventing a figure.
          offers: {
            "@type": "AggregateOffer",
            priceCurrency: "USD",
            lowPrice: String(PRICING.lite.monthly),
            highPrice: String(PRICING.max.monthly),
            offerCount: 3,
            description:
              `Free trial available. Monthly plans: Lite $${PRICING.lite.monthly}, ` +
              `Pro $${PRICING.pro.monthly}, Max $${PRICING.max.monthly}. Billed yearly: ` +
              `Lite $${PRICING.lite.yearlyMonthly}/mo, Pro $${PRICING.pro.yearlyMonthly}/mo, ` +
              `Max $${PRICING.max.yearlyMonthly}/mo.`,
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
