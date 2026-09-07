import { notFound } from "next/navigation";

import { BoostedPartnerHandlesHarness } from "./BoostedPartnerHandlesHarness";

/**
 * Visual-verification harness — ADMIN PARTNER HANDLES (all four platforms out,
 * each with its own handle field).
 *
 * The real screen needs an admin session, a boosted UGC Deal, and both boosted
 * migrations applied; none of those exist locally, so this harness feeds
 * `AdminBoostedAccountsTab` a stubbed `fetch` and nothing else.
 *
 * `?theme=dark` wraps the page in `.dark` SERVER-SIDE. That matters: a
 * post-load `classList.add("dark")` is reverted by the theme provider on boot,
 * so a "dark" screenshot taken that way is really a light one.
 * `?fail=TIKTOK` makes that one platform's attach refuse, which is how the
 * PARTIAL-failure state (two added, one refused) is looked at.
 *
 * Gated out of production builds: this route only renders under `next dev`.
 * It holds no data and makes no query.
 */
export default async function BoostedPartnerHandlesHarnessPage({
  searchParams,
}: {
  // Next 16: searchParams is a Promise and must be awaited.
  searchParams?: Promise<{ theme?: string; fail?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  return (
    <BoostedPartnerHandlesHarness
      dark={params?.theme === "dark"}
      failPlatforms={(params?.fail ?? "").split(",").filter(Boolean)}
    />
  );
}
