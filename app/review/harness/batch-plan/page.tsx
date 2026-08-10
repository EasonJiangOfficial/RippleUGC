import { notFound } from "next/navigation";

import {
  BatchPlanHarness,
  type BatchHarnessWorld,
} from "@/e2e/visual/harness-components/BatchPlanHarness";

/**
 * Visual-verification harness — the "Batch plan vids" panel, rendered from the
 * REAL `components/posts/composer/BatchPlanPanel.tsx` against stubbed
 * transport. See `e2e/visual/README.md` for how this is captured and why it
 * exists.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`.
 *
 * `?world=source|drive|plan|premiumShortfall|capped|editAssign|editShortfall|
 * editGateClosed|results` — the states are
 * SITUATIONAL, and the two that matter most are the ones that talk about money
 * and about the day cap, so one screenshot proves nothing about the others.
 */
const WORLDS: readonly BatchHarnessWorld[] = [
  "source",
  "drive",
  "plan",
  "premiumShortfall",
  "capped",
  "editAssign",
  "editShortfall",
  "editGateClosed",
  "results",
];

export default async function BatchPlanHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ world?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const { world } = await searchParams;
  const name = (WORLDS as readonly string[]).includes(world ?? "")
    ? (world as BatchHarnessWorld)
    : "source";

  return <BatchPlanHarness world={name} />;
}
