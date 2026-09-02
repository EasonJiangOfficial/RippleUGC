import { notFound } from "next/navigation";

import { BoostedPartnerTikTokSettingsHarness } from "./BoostedPartnerTikTokSettingsHarness";

/**
 * Visual-verification harness — TIKTOK ADVANCED SETTINGS FOR A BOOSTED
 * (partner-managed) HANDLE.
 *
 * The real screen needs a session, a boosted UGC Deal and a PARTNER row, none
 * of which exist without a database, so this feeds the real panel a stubbed
 * `fetch`. See the component for what it does and does not prove.
 *
 * Gated out of production builds: renders only under `next dev`. It holds no
 * data and makes no query.
 */
export default async function BoostedPartnerTikTokSettingsHarnessPage({
  searchParams,
}: {
  // Next 16: searchParams is a Promise and must be awaited.
  searchParams?: Promise<{ theme?: string; rail?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const params = await searchParams;
  return (
    <BoostedPartnerTikTokSettingsHarness
      dark={params?.theme === "dark"}
      aggregator={params?.rail === "aggregator"}
    />
  );
}
