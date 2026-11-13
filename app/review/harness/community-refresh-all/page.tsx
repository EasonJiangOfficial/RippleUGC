import { notFound } from "next/navigation";
import { CommunityRefreshAllHarness } from "./CommunityRefreshAllHarness";

/**
 * /review/harness/community-refresh-all?state=idle|running|done
 * The real /community/creators page over a fixture API: the "Refresh all"
 * header action at rest, mid-run ("Refreshing 1 of 3…"), and after it.
 * Gated out of production. Fixture only. No query, no network.
 */
export default async function CommunityRefreshAllHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const { state } = await searchParams;
  const s = state === "running" || state === "done" ? state : "idle";
  return <CommunityRefreshAllHarness key={s} state={s} />;
}
