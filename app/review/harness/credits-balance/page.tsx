"use client";

import { notFound } from "next/navigation";
import { CreditsBalanceStates } from "@/e2e/visual/harness-components/CreditsBalanceStates";

/**
 * Visual-verification harness — the Hyper Credits balance card
 * (`components/credits/CreditBalanceCard.tsx`), in every state a creator can
 * land in: healthy, low, empty, exactly one credit, four digits, frozen by an
 * operator, and the LITE case that must render NOTHING (owner spec Q8).
 * See `e2e/visual/README.md`.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It renders the REAL component against fixtures and a stubbed
 * `fetch` — never a live query, never the (production) database.
 */
export default function CreditsBalanceHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <CreditsBalanceStates />;
}
