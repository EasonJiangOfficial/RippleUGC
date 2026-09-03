/**
 * The marketing landing page.
 *
 * A THIN SERVER COMPONENT on purpose. The page body is client-side
 * (`app/LandingClient.tsx`), but the SEO structured data must be
 * server-rendered to be indexed, and it reads the CSP nonce from request
 * headers.
 *
 * That nonce read used to live in the ROOT LAYOUT, where `headers()` opted
 * every route in the app into dynamic rendering — a build measured 794 routes
 * dynamic against exactly 1 static, including `/terms` and `/privacy`, which
 * fetch nothing. It also silently defeated `export const revalidate = 300` on
 * `app/portfolio/[slug]`. Keeping it here confines the dynamic cost to the one
 * page that actually needs the markup.
 */
import LandingClient from "./LandingClient";
import { ProductJsonLd } from "@/components/seo/ProductJsonLd";

export default function LandingPage() {
  return (
    <>
      <ProductJsonLd />
      <LandingClient />
    </>
  );
}
