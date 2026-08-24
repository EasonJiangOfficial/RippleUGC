import { notFound } from "next/navigation";

import { FocusStickyCopyHarness } from "./FocusStickyCopyHarness";

/**
 * Visual-verification harness for three visual tickets that share one thing:
 * none of their surfaces can be reached without a database.
 *
 *   1. b41380c0 — the focus halo is a `box-shadow`, and `transition-all`
 *      animated it, so the ring FADED IN over 200ms.
 *   2. 977b016c — three sticky bars rendered a blurred translucent plate,
 *      which app/globals.css says the language never uses.
 *   3. cdcda74e — the dashboard disclosure said "campaign" three times.
 *
 * `?before=1` renders each case as it shipped, so BEFORE and AFTER are the
 * same page at the same viewport. The focus case reproduces its "before" with
 * an INLINE `transition-property: all` — inline style outranks the stylesheet
 * override, which is the only faithful way to show the old behaviour now that
 * the fix is global.
 *
 * `?theme=dark` wraps the page in `.dark` SERVER-SIDE. A post-load
 * `classList.add("dark")` is reverted by the theme provider on boot, so a
 * "dark" screenshot taken that way is really a light one.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 * It holds no data and makes no query.
 */
export default async function FocusStickyCopyHarnessPage({
  searchParams,
}: {
  // Next 16: searchParams is a Promise and must be awaited.
  searchParams?: Promise<{ theme?: string; before?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const params = await searchParams;
  return (
    <FocusStickyCopyHarness
      dark={params?.theme === "dark"}
      before={params?.before === "1"}
    />
  );
}
