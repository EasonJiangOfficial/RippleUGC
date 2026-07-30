"use client";

import { useSearchParams } from "next/navigation";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ConnectWarmupWarningModal } from "@/components/accounts/ConnectWarmupWarningModal";
import { CloseCycleConfirmModal } from "@/components/brand/CloseCycleConfirmModal";
import { RemoveCreatorDialog } from "@/components/brand/RemoveCreatorDialog";

/**
 * Visual-verification harness — the blocker fix for Instagram connect being
 * physically impossible on small phones (PR #1161 follow-up).
 *
 * `?case=instagram-connect` (default) — the real `ConnectWarmupWarningModal`
 * with `platformLabel="Instagram"`, real `Modal` (real scroll-lock, real
 * `max-h`/`overflow-y-auto` fix). This is the modal under test.
 *
 * `?case=close-cycle` and `?case=remove-creator` render two OTHER real,
 * `Modal`-based components (both fetch-free / props-in-callback-out, so no
 * stub needed) as a regression check: neither should grow a scrollbar, shift
 * its centering, or lose its rounded-corner clipping from the shared `Modal`
 * change.
 *
 * Gated out of production builds — this route only renders under `next dev`
 * (see `e2e/visual/README.md` for the harness family's full rationale).
 * Fixture data only, no fetch, never a live query.
 */
function Inner() {
  const kase = useSearchParams().get("case") ?? "instagram-connect";

  if (kase === "close-cycle") {
    return (
      <CloseCycleConfirmModal
        isOpen
        cycleTotalOwed={4820.5}
        route="WISE_BATCH"
        wiseSplit={{
          wiseEligibleTotalCents: 482050,
          eligibleCount: 6,
          ineligibleCount: 1,
          balanceState: "sufficient",
          availableBalanceCents: 900000,
        }}
        connectPreview={null}
        railSummary={{
          wiseCount: 6,
          stripeCount: 0,
          manualCount: 1,
          unsetCount: 0,
          autoOffCount: 1,
        }}
        loading={false}
        previewError={false}
        driftMessage={null}
        closing={false}
        onRefreshPreview={() => {}}
        onConfirm={() => {}}
        onClose={() => {}}
      />
    );
  }

  if (kase === "remove-creator") {
    return (
      <RemoveCreatorDialog
        open
        creatorName="Jordan Ellis"
        isRemoving={false}
        onConfirm={() => {}}
        onClose={() => {}}
      />
    );
  }

  return (
    <ConnectWarmupWarningModal
      isOpen
      onCancel={() => {}}
      onConfirm={() => {}}
      platformLabel="Instagram"
    />
  );
}

export default function ConnectWarmupWarningModalHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <Suspense fallback={null}>
      <Inner />
    </Suspense>
  );
}
