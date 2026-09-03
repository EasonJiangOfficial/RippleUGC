import { notFound } from "next/navigation";

import { AccountsBoostedMarkHarness } from "./AccountsBoostedMarkHarness";

/**
 * Visual-verification harness — Your Accounts, a partner (boosted) card beside
 * an ordinary OAuth card. See the component's docblock for what is judged.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 * It holds no data and makes no query.
 */
export default function AccountsBoostedMarkHarnessPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <AccountsBoostedMarkHarness />;
}
