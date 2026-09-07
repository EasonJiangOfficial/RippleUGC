"use client";

/**
 * Visual-verification harness for the /editor/jobs page shape — above all the
 * two panels that had NEVER RENDERED IN PRODUCTION until they were mounted
 * there on 2026-08-27.
 *
 * ⚠️ THE REAL COMPONENTS, ON THE FIXTURES THAT ALREADY EXIST. Nothing is
 * re-declared here: `e2e/visual/fixtures/editor-marketplace.ts` already carries
 * `POPULATED_QUEUE` / `CLAIMED_ONLY_QUEUE` / `DELIVERED_ONLY_QUEUE` and the
 * frozen `NOW`, which is why every "19h to deliver" is byte-stable across
 * captures. A second fixture set is a second thing to drift.
 *
 * The `PageHeader` + section headings mirror the shipped page so a capture is
 * evidence about the real layout, not about a panel floating in space.
 *
 * ⚠️ NO FETCH, NO TRANSPORT CALLBACKS. `onDeliver`/`onLoadAssets` are omitted
 * on purpose: the panels degrade to read-only, which is what a screenshot
 * wants, and nothing here can reach a real request.
 */
import {
  EditorClaimedJobsPanel,
  EditorDeliveredJobsPanel,
} from "@/components/editor/EditorMarketplaceBoard";
import { PageHeader } from "@/components/ui/PageHeader";
import {
  CLAIMED_ONLY_QUEUE,
  DELIVERED_ONLY_QUEUE,
  NOW,
  POPULATED_QUEUE,
} from "@/e2e/visual/fixtures/editor-marketplace";

export function EditorWorkHarness({
  variant,
  dark,
}: {
  variant: string;
  dark: boolean;
}) {
  const claimed =
    variant === "empty" || variant === "delivered"
      ? []
      : variant === "claimed"
        ? CLAIMED_ONLY_QUEUE.claimed
        : POPULATED_QUEUE.claimed;
  const delivered =
    variant === "empty" || variant === "claimed"
      ? []
      : variant === "delivered"
        ? DELIVERED_ONLY_QUEUE.delivered
        : POPULATED_QUEUE.delivered;
  const capacity = POPULATED_QUEUE.capacity;

  return (
    <div className={dark ? "dark" : undefined}>
      <div className="flex w-full flex-col gap-8 bg-[var(--background)]">
        <p className="font-mono text-micro uppercase text-themed-dim">
          DEMO DATA · case={variant} · {dark ? "dark" : "light"} · frozen at{" "}
          {NOW.toISOString()}
        </p>

        <PageHeader
          title="Jobs"
          description="Everything you have in flight. Assigned client work first, then the marketplace jobs you claimed, then what you have already handed back."
          actions={
            <span className="font-mono text-label uppercase tabular-nums text-themed-muted">
              {capacity.activeClaims} of {capacity.maxActiveClaims} active jobs
            </span>
          }
        />

        <EditorClaimedJobsPanel rows={claimed} capacity={capacity} now={NOW} />
        <EditorDeliveredJobsPanel rows={delivered} now={NOW} />
      </div>
    </div>
  );
}
