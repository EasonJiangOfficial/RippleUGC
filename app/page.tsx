/**
 * The marketing landing page.
 *
 * A THIN SERVER COMPONENT on purpose. The page body is client-side
 * (`app/LandingClient.tsx`), but the SEO structured data must be
 * server-rendered to be indexed, and it reads the CSP nonce from request
 * headers.
 *
 * The root layout waits for a request because the site's nonce-based CSP
 * requires dynamically rendered HTML on every page. ProductJsonLd also reads
 * that request nonce to authorize its own inline structured-data script.
 */
import LandingClient from "./LandingClient";
import { ProductJsonLd } from "@/components/seo/ProductJsonLd";
import { FaqJsonLd } from "@/components/seo/FaqJsonLd";

export default function LandingPage() {
  return (
    <>
      <ProductJsonLd />
      <FaqJsonLd />
      <LandingClient />
    </>
  );
}
