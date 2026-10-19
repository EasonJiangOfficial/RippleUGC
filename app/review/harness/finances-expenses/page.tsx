import { notFound } from "next/navigation";

import { FinancesExpensesHarness } from "./FinancesExpensesHarness";

/**
 * Visual-verification harness for the Finances page's Expenses card and the
 * Profit / Money Lost tiles. Renders the SHIPPED page against a stubbed fetch.
 * `?empty=1` starts with no expenses. Dark mode: set localStorage.theme
 * before boot (a post-load class toggle is reverted by the theme provider).
 * Gated out of production. Fixture only. No query.
 */
export default async function FinancesExpensesHarnessPage({
  searchParams,
}: {
  searchParams?: Promise<{ empty?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  return <FinancesExpensesHarness empty={params?.empty === "1"} />;
}
