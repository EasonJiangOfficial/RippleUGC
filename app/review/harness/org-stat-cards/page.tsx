import { notFound } from "next/navigation";

import { OrgStatCardsHarness } from "./OrgStatCardsHarness";

/**
 * Visual-verification harness — ORG STAT CARDS.
 *
 * The leader tile row and the member hero row, from one fixture, on one page.
 * Screenshotted at 1440 and 390 in both themes for the convergence in
 * components/org/StatTile.tsx.
 *
 * `?theme=dark` wraps the page in `.dark` SERVER-SIDE. That matters: a
 * post-load `classList.add("dark")` is reverted by the theme provider on boot,
 * so a "dark" screenshot taken that way is really a light one.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 * It holds no data and makes no query.
 */
export default async function OrgStatCardsHarnessPage({
  searchParams,
}: {
  // Next 16: searchParams is a Promise and must be awaited.
  searchParams?: Promise<{ theme?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  return <OrgStatCardsHarness dark={params?.theme === "dark"} />;
}
