import { notFound } from "next/navigation";
import { PlannerCampaignReassignStates } from "@/e2e/visual/harness-components/PlannerCampaignReassignStates";

/**
 * Visual-verification harness — the ALREADY-ASSIGNED campaign chip on the
 * Auto Poster slideout (`components/posts/PlannerSlideout.tsx`), owner:
 * "if it's set to a campaign I should be able to click on it to change it".
 *
 * `?case=changeable` (default) — multiple postable campaigns exist; the chip
 * is the same live `<Select>` as the unset-picker path, pre-selected.
 * `?case=locked` — only one postable campaign exists; the chip stays static
 * with a visible reason instead of a dead-looking control.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`.
 */
const CASES = ["changeable", "locked"] as const;

export default async function PlannerCampaignReassignHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ case?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const raw = (await searchParams).case;
  const kase = (CASES as readonly string[]).includes(raw ?? "")
    ? (raw as string)
    : "changeable";

  return <PlannerCampaignReassignStates kase={kase} />;
}
