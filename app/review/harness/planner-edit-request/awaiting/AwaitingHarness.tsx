"use client";

/**
 * The REAL `AwaitingFinalVideoCard`, uncharged and charged (2026-10-23).
 * An included edit moved no credits, so it carries no "N credits charged" chip
 * and its cancel confirmation has no refund sentence; a charged one keeps both.
 */
import { AwaitingFinalVideoCard } from "@/components/posts/AwaitingFinalVideoCard";

export function AwaitingHarness() {
  return (
    <div className="mx-auto max-w-xl space-y-6 p-6" data-testid="awaiting-harness">
      <AwaitingFinalVideoCard
        claimed={false}
        destinationName="Ripple editors"
        creditsCharged={0}
        onCancel={() => {}}
        initialConfirming
      />
      <AwaitingFinalVideoCard
        claimed={false}
        destinationName="Ripple editors"
        creditsCharged={4}
        onCancel={() => {}}
        initialConfirming
      />
      <AwaitingFinalVideoCard claimed destinationName="Ripple editors" creditsCharged={4} deadlineLabel="Due back by Oct 24" />
    </div>
  );
}
