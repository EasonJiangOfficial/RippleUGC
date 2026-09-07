"use client";

/**
 * Visual-verification harness — the REAL `BatchPlanPanel`, driven by stubbed
 * transport. See `e2e/visual/README.md`.
 *
 * Fidelity level 3 ("real import + stubbed transport"), which the README asks
 * for whenever it is reachable: the component is IMPORTED, not copied, so this
 * harness cannot drift from the shipped UI. Only `BatchRunDeps` is replaced —
 * the panel's own seam, the one production leaves undefined.
 *
 * Every state below is reached by driving the REAL controls (the file input,
 * Continue, Plan). Nothing is hand-fed, so a screenshot proves the interaction
 * produces the state rather than that a fixture renders.
 *
 * ═══ REPOINTED 2026-08-26 ══════════════════════════════════════════════════
 * This harness was written against a DRAFT `BatchPlanPanel` that took a single
 * `gate={{ remainingPostsToday }}` prop and REFUSED an over-cap batch on the
 * source screen. The panel that actually ships takes `allowance`
 * (`{ limit, remaining }`), and it WARNS on the plan screen instead of
 * refusing. The three harness gate names are unchanged and still mean the same
 * three situations; only the prop they are expressed in moved:
 *
 *   "ready"   remainingPostsToday: null → { limit: null, remaining: null }
 *             Uncapped (ADMIN). `null` meant "no ceiling" in both shapes, and
 *             the panel's `remaining !== null` read is what makes it uncapped.
 *   "loading" gate: null            → allowance: null
 *             The read has not landed. Identical in both shapes, and the panel
 *             deliberately renders NO cap line rather than inventing "0 left".
 *   "capped"  remainingPostsToday: 2 → { limit: 40, remaining: 2 }
 *             Two posts left. `remaining` carries the whole old meaning; the
 *             `limit` is NEW because the shipped sentence quotes the ceiling
 *             too, and 40 is the lowest real `PLAN_LIMITS[*].postsPerDay`, the
 *             only plan on which "2 left" is an ordinary afternoon.
 *
 * `editGate` and `autoEditGate` are pinned to `null` rather than left
 * undefined: undefined makes the panel FETCH them, and a harness route must
 * never talk to a live endpoint. `null` is "unknown", which fails the auto-edit
 * toggle closed — correct here, since none of these scenarios flips it (the
 * auto-edit worlds are `BatchPlanHarness`'s job).
 */
import { useMemo } from "react";

import { BatchPlanPanel } from "@/components/posts/composer/BatchPlanPanel";
import type { BatchRunDeps } from "@/lib/planner/batch-plan-run";

export type HarnessGate = "ready" | "loading" | "capped";
export type HarnessRun = "ok" | "slow" | "fail" | "partial";

type Allowance = { limit: number | null; remaining: number | null } | null;

const ALLOWANCES: Record<HarnessGate, Allowance> = {
  ready: { limit: null, remaining: null },
  loading: null,
  capped: { limit: 40, remaining: 2 },
};

/** A response the panel's `errorMessage` / JSON reads can handle. */
function json(status: number, body: unknown): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
  } as unknown as Response;
}

export function BatchPlanPanelHarness({
  gate,
  run,
}: {
  readonly gate: HarnessGate;
  readonly run: HarnessRun;
}) {
  const runDeps = useMemo<Partial<BatchRunDeps>>(
    () => ({
      isCancelled: () => false,
      uploadVideo: async (_file, onProgress) => {
        if (run === "slow") {
          // Tick to a recognisable mid-upload percentage, then HANG. A
          // screenshot of "in flight" has to be of a frame that stays put.
          for (const pct of [10, 25, 40]) {
            onProgress(pct);
            await new Promise((r) => setTimeout(r, 120));
          }
          await new Promise(() => {});
        }
        onProgress(100);
        return { videoId: `vid-${Math.random().toString(36).slice(2, 8)}` };
      },
      fetch: (async (_url: string, init?: RequestInit) => {
        if (run === "fail") {
          return json(500, { error: "Internal server error" });
        }
        const body = JSON.parse(String(init?.body)) as {
          items: { ref: string }[];
        };
        return json(201, {
          outcomes: body.items.map((i, index) =>
            // ⛳ A PARTIAL SUCCESS MUST NOT LOOK LIKE A FAILURE. One row
            // refused out of six is the state the summary line has to get
            // right, so it is a capturable frame.
            run === "partial" && index === 1
              ? {
                  ref: i.ref,
                  status: "failed",
                  phase: "plan",
                  code: "REFUSED",
                  message: "That schedule time is in the past.",
                }
              : { ref: i.ref, status: "planned", postId: `post-${i.ref}` },
          ),
        });
      }) as unknown as typeof fetch,
    }),
    [run],
  );

  return (
    <BatchPlanPanel
      campaigns={[
        { id: "camp-glow", name: "Glow Skincare" },
        { id: "camp-brew", name: "Nine Bar Coffee" },
      ]}
      allowance={ALLOWANCES[gate]}
      editGate={null}
      autoEditGate={null}
      onBack={() => {}}
      onPlanned={() => {}}
      onOpenDriveAutoPost={() => {}}
      runDeps={runDeps}
    />
  );
}
