import { notFound } from "next/navigation";
import { AutoPosterHarness } from "@/e2e/visual/harness-components/AutoPosterHarness";
import type { HarnessWorldName } from "@/e2e/visual/fixtures/auto-poster";

/**
 * Visual-verification harness — the REDESIGNED Auto Poster page, rendered from
 * the real `app/posts/create/page.tsx` against stubbed fixture transport.
 * See `e2e/visual/README.md` for how this is captured and why it exists.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`. It ships stubbed fixture data only — never a live query.
 *
 * `?world=populated|firstRun|emptyQueue|oneCampaign|noCampaigns|driveWatching`
 * selects which situation to render; the redesign's empty states are
 * SITUATIONAL, so one screenshot proves nothing about the others.
 * `oneCampaign`/`noCampaigns` exist for the composer's campaign step, whose
 * whole point is that it is ABSENT when there is nothing to decide.
 * `driveWatching` exists because the header's Drive button is label-DERIVED
 * (PRD §4-rev D11) — "Set up Drive" and "Edit Drive · <folder>" are two
 * different renders and neither proves the other.
 */
export default async function AutoPosterHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ world?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const { world } = await searchParams;
  const name: HarnessWorldName =
    world === "firstRun" ||
    world === "emptyQueue" ||
    world === "oneCampaign" ||
    world === "noCampaigns" ||
    world === "driveWatching"
      ? world
      : "populated";

  return <AutoPosterHarness world={name} />;
}
