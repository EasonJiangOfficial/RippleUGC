import { notFound } from "next/navigation";

import {
  DriveRailChoice,
  type DriveRailWorld,
} from "@/e2e/visual/harness-components/DriveRailChoice";

/**
 * Visual-verification harness — the Drive watch folder's RAIL CHOICE, rendered
 * from the REAL `components/posts/DriveAutoPostSettings.tsx` against stubbed
 * transport. See `e2e/visual/README.md` for how this is captured and why it
 * exists.
 *
 * Gated out of production builds (`next build` / `next start` / any Vercel
 * deploy always run with NODE_ENV=production): this route only renders under
 * `next dev`.
 *
 * `?world=boosted|normal|ineligible` — the control is DESIGNED to behave
 * differently in each (offered / greyed-with-reason / absent), so one
 * screenshot proves nothing about the other two.
 */
const WORLDS: readonly DriveRailWorld[] = ["boosted", "normal", "ineligible"];

export default async function DriveRailChoiceHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ world?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const { world } = await searchParams;
  const name = (WORLDS as readonly string[]).includes(world ?? "")
    ? (world as DriveRailWorld)
    : "boosted";

  return <DriveRailChoice world={name} />;
}
