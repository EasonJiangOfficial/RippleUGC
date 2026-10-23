"use client";

import { notFound } from "next/navigation";
import { CreditsPageStates } from "@/e2e/visual/harness-components/CreditsPageStates";

/**
 * Visual-verification harness — the REAL `/credits` page
 * (`app/credits/page.tsx`), behind a stubbed `fetch` for
 * `/api/credits/balance` and `/api/credits/packs`. See `e2e/visual/README.md`.
 *
 * `/credits` is auth-gated and reads the (production-cloned) database in its
 * real form, so it was never actually rendered and checked — this harness
 * closes that gap the same way `credits-balance` does for the balance card
 * alone, but for the whole page: the pack cards next to the platform-aware
 * slider, and the "Assumes N platforms" label the slider fix added.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`.
 */
export default function CreditsPageHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <CreditsPageStates />;
}
