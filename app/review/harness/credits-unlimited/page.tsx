"use client";

import { notFound } from "next/navigation";
import { CreditsUnlimitedStates } from "@/e2e/visual/harness-components/CreditsUnlimitedStates";

/**
 * Visual-verification harness: ADMIN ("Unlimited" / "Included for admins")
 * versus CREATOR on the balance card, the sidebar pill, the /credits page and
 * the cost notes. `?who=admin|creator&surface=card|sidebar|credits|note|boost`.
 * See `e2e/visual/README.md`.
 *
 * Gated out of production builds: `next build` sets NODE_ENV=production, so
 * this route 404s on every deploy.
 */
export default function CreditsUnlimitedHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <CreditsUnlimitedStates />;
}
