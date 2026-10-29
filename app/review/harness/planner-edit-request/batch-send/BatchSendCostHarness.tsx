"use client";

/**
 * The REAL `BatchSendToEditorPanel`, with the edit gate injected, so the three
 * money states of "Several" are looked at rather than imagined (2026-10-23):
 *
 *   pool-in-limit   Pro/Max, the month's included edits cover the batch:
 *                   NO figure anywhere, no cost line, no buy button.
 *   pool-over-limit past the allowance, balance covers it: the button reads
 *                   "... · N credits" and ONE line carries the paid figure.
 *   pool-no-credits past the allowance, balance does not: the pinned
 *                   MONTHLY_EDIT_LIMIT sentence plus the buy button.
 *   assigned        a named editor: never a suffix, not even "Free".
 *
 * Transport is stubbed at `window.fetch` for the access payload only; nothing
 * here reaches a database.
 */
import { useEffect, useState } from "react";
import { BatchSendToEditorPanel } from "@/components/posts/composer/BatchSendToEditorPanel";
import type { EditRequestGateDto } from "@/components/editing/edit-request-dto";

export type BatchSendCostCase =
  | "pool-in-limit"
  | "pool-over-limit"
  | "pool-no-credits"
  | "assigned";

const GATES: Record<BatchSendCostCase, EditRequestGateDto> = {
  // 3 videos in the capture, 5 included edits left.
  "pool-in-limit": gate(8, 5),
  // 3 videos, 1 included: 2 paid x 4 = 8 credits, balance exactly covers it.
  "pool-over-limit": gate(8, 1),
  // Allowance spent, balance 2: below one edit.
  "pool-no-credits": gate(2, 0),
  assigned: gate(0, 0),
};

function gate(balanceCredits: number, monthlyEditsRemaining: number): EditRequestGateDto {
  return {
    plan: "PRO",
    planEligible: true,
    creditMetered: true,
    balanceCredits,
    requiredCredits: 4,
    accountStatus: "ACTIVE",
    monthlyEditsRemaining,
  };
}

function json(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

export function BatchSendCostHarness({ kase }: { readonly kase: BatchSendCostCase }) {
  const [ready, setReady] = useState(false);
  const assigned = kase === "assigned";

  useEffect(() => {
    const real = window.fetch;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/creator/editors")) {
        return json({
          orgs: [],
          sendClips: {
            allowed: true,
            hasAssignedEditor: assigned,
            poolEligible: !assigned,
            editors: assigned ? [{ userId: "editor-1", name: "Maya", brandId: null }] : [],
            editorName: assigned ? "Maya" : null,
            defaultEditorUserId: assigned ? "editor-1" : null,
          },
          autoEditing: { enabled: true },
          remainingPostsToday: null,
        });
      }
      return real(input as RequestInfo, init);
    }) as typeof window.fetch;
    setReady(true);
    return () => {
      window.fetch = real;
    };
  }, [assigned]);

  if (!ready) return null;
  return (
    <div className="mx-auto max-w-xl p-6" data-testid="batch-send-cost-harness">
      <BatchSendToEditorPanel gate={GATES[kase]} onSent={() => {}} onCancel={() => {}} />
    </div>
  );
}
