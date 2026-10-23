import { headers } from "next/headers";
import { landingFaqJsonLd } from "@/lib/landing/faq";

/**
 * FAQPage structured data for the landing page's FAQ section.
 *
 * Same confinement and nonce rules as `ProductJsonLd` (read its docblock):
 * rendered from `app/page.tsx` only, never the root layout, and the inline
 * script carries the request nonce because the CSP is `'strict-dynamic'`.
 *
 * The questions come from `LANDING_FAQ_GROUPS`, the same array the visible
 * accordion renders, so the two cannot drift.
 */
export async function FaqJsonLd() {
  const nonce = (await headers()).get("x-nonce") ?? undefined;

  return (
    <script
      type="application/ld+json"
      nonce={nonce}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: JSON.stringify(landingFaqJsonLd()) }}
    />
  );
}
