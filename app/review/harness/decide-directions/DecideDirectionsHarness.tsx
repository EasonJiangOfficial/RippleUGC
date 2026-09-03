"use client";

/**
 * The switcher. See page.tsx for why this harness exists.
 *
 * ⚠️ `key={direction}` IS LOAD-BEARING. Two of the three directions own a
 * canvas (one 2D, one WebGL) whose context is created in an effect. Without a
 * key, switching direction would reuse the same React subtree and leave the
 * previous direction's context alive behind the new one's. The key forces a
 * clean unmount, which runs each direction's own teardown.
 */
import { useState } from "react";

import { EarningsFlow } from "@/components/pricing/EarningsFlow";
import {
  DEFAULT_FLOW_DIRECTION,
  FLOW_DIRECTIONS,
  FLOW_DIRECTION_LABELS,
  type FlowDirection,
} from "@/components/pricing/flow/directions";
import { FLOW_DEFAULTS } from "@/lib/landing/earnings-flow";
import type { PlanNeeds } from "@/components/pricing/flow/recommend";

/**
 * A sample month for "jump to reveal": 150 posted, 60 edited, 30 boosted,
 * 4 deals. Chosen so the recommendation is INTERESTING rather than trivial —
 * it clears Lite's caps, needs editing (which Lite cannot do), and lands on a
 * credit figure Pro does not fully include, so the top-up line is exercised
 * too. A sample that resolves to "Lite is fine" would show none of the screen.
 */
const SAMPLE_NEEDS: PlanNeeds = {
  posted: 150,
  edited: 60,
  boosted: 30,
  deals: 4,
};

export function DecideDirectionsHarness() {
  const [direction, setDirection] = useState<FlowDirection>(
    DEFAULT_FLOW_DIRECTION,
  );
  const [onReveal, setOnReveal] = useState(false);
  /** Bump to force a fresh mount, e.g. to replay the entrance choreography. */
  const [nonce, setNonce] = useState(0);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-heading-2 text-themed">
          Harness: /pricing/decide visual directions
        </h1>
        <p className="mt-1 text-body-sm text-themed-muted">
          The same flow, the same questions, the same recommender. Only the
          ambience layer changes. Pick one.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {FLOW_DIRECTIONS.map((id) => (
          <button
            key={id}
            type="button"
            data-direction-switch={id}
            aria-pressed={direction === id}
            onClick={() => setDirection(id)}
            className={`border px-4 py-2.5 text-control transition-colors duration-state ease-state ${
              direction === id
                ? "border-[var(--color-primary)] text-[var(--text-primary)]"
                : "border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            {FLOW_DIRECTION_LABELS[id]}
          </button>
        ))}

        <span className="mx-2 h-6 w-px bg-[var(--border)]" aria-hidden="true" />

        <button
          type="button"
          data-jump-reveal=""
          aria-pressed={onReveal}
          onClick={() => {
            setOnReveal((v) => !v);
            setNonce((n) => n + 1);
          }}
          className="border border-[var(--border)] px-4 py-2.5 text-control text-[var(--text-muted)] transition-colors duration-state ease-state hover:text-[var(--text-primary)]"
        >
          {onReveal ? "Back to question 1" : "Jump to reveal"}
        </button>
        <button
          type="button"
          data-replay=""
          onClick={() => setNonce((n) => n + 1)}
          className="border border-[var(--border)] px-4 py-2.5 text-control text-[var(--text-muted)] transition-colors duration-state ease-state hover:text-[var(--text-primary)]"
        >
          Replay entrance
        </button>
      </div>

      <div className="-mx-4 sm:-mx-6 lg:-mx-10 xl:-mx-14 2xl:-mx-20">
        {/* Negative gutters: the harness shell adds a page gutter that the real
            /pricing/decide surface does not have around this stage, and the
            flow is a full-bleed plate. Cancelling it here is what makes the
            capture match the product rather than a padded copy of it. */}
        <EarningsFlow
          key={`${direction}-${onReveal}-${nonce}`}
          direction={direction}
          initialAnswers={FLOW_DEFAULTS}
          initialNeeds={SAMPLE_NEEDS}
          startOnReveal={onReveal}
          onExit={() => setOnReveal(false)}
        />
      </div>
    </div>
  );
}
