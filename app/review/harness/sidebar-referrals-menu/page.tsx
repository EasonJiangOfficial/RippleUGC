import { notFound } from "next/navigation";
import { SidebarReferralsMenu } from "@/e2e/visual/harness-components/SidebarReferralsMenu";

/**
 * Visual-verification harness — Referrals moved from the sidebar nav into
 * the account dropdown. `?locked=0|1` (default unlocked).
 *
 * Gated out of production builds.
 */
export default async function SidebarReferralsMenuHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ locked?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const sp = await searchParams;
  return <SidebarReferralsMenu kase={{ locked: sp.locked === "1" }} />;
}
