import { notFound } from "next/navigation";

import {
  BatchPostHarness,
  type BatchPostHarnessWorld,
} from "@/e2e/visual/harness-components/BatchPostHarness";

/**
 * Visual-verification harness — the "many finished videos" batch POST panel,
 * rendered from the REAL `components/posts/composer/BatchPostPanel.tsx` against
 * stubbed transport. The sibling of `/review/harness/batch-plan`; see
 * `e2e/visual/README.md`.
 *
 * Gated out of production builds exactly as that one is: this route only
 * renders under `next dev`.
 *
 * `?world=schedule|brandManaged|results|boostedResults`.
 */
const WORLDS: readonly BatchPostHarnessWorld[] = [
  "schedule",
  "brandManaged",
  "results",
  "boostedResults",
];

export default async function BatchPostHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ world?: string }>;
}) {
  if (process.env.NODE_ENV === "production") notFound();

  const { world } = await searchParams;
  const name = (WORLDS as readonly string[]).includes(world ?? "")
    ? (world as BatchPostHarnessWorld)
    : "schedule";

  return <BatchPostHarness world={name} />;
}
