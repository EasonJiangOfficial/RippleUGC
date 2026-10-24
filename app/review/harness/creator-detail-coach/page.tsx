import { notFound } from "next/navigation";

import { CreatorDetailCoachStates } from "@/e2e/visual/harness-components/CreatorDetailCoachStates";

/**
 * Visual-verification harness for the coach creator page: the REAL
 * app/community/creators/[id]/page.tsx over a stubbed fetch.
 * `?state=new`: the screenshot creator (1 TikTok account, 2 videos, 1 UGC
 * deal, empty notes, no roadmap, no Discord channel). Default: an active
 * student. `?view=readonly`: under a View-as session (no composers).
 * `?twin=brand`: the same fixture on the brand twin page.
 * Gated out of production. Fixture only. No query.
 */
export default async function CreatorDetailCoachHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string; view?: string; twin?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const sp = await searchParams;
  return (
    <CreatorDetailCoachStates
      state={sp.state === "new" ? "new" : "active"}
      readOnly={sp.view === "readonly"}
      twin={sp.twin === "brand" ? "brand" : "community"}
    />
  );
}
