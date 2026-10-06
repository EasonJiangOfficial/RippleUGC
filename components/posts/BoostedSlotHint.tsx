"use client";

import { useEffect, useRef, useState } from "react";
import type { BoostedSlotProblem } from "@/lib/scheduling/boosted-window";

/**
 * Boosted posting's two Swello rules, shown under the time picker, with the
 * next slot Swello accepts one tap away. The words come from the server
 * (`GET /api/posts/boosted-slot`), which reads Swello's live capabilities and
 * the same guard every write runs, so this hint and the refusal agree.
 */
type Answer = { summary: string; problem: BoostedSlotProblem | null };

const WARNING_CLASS =
  "mt-2 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_12%,transparent)] px-2.5 py-2 text-xs text-[var(--color-danger)]";

export function BoostedSlotHint({
  scheduledAt,
  accountIds,
  postId,
  onUseSlot,
  autoApply = false,
}: {
  /** The picker's value: local `YYYY-MM-DDTHH:mm` or an ISO instant. */
  scheduledAt: string;
  accountIds: readonly string[];
  postId?: string;
  /** Receives the suggested ISO instant. */
  onUseSlot: (iso: string) => void;
  /** Move OUR default to the suggestion. Never set once the creator picked a time. */
  autoApply?: boolean;
}) {
  const [answer, setAnswer] = useState<Answer | null>(null);
  const apply = useRef(onUseSlot);
  apply.current = onUseSlot;
  const ids = accountIds.join(",");

  useEffect(() => {
    const at = new Date(scheduledAt);
    const query = new URLSearchParams({
      ...(Number.isNaN(at.getTime()) ? {} : { at: at.toISOString() }),
      ...(ids ? { accountIds: ids } : {}),
      ...(postId ? { postId } : {}),
    });
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/posts/boosted-slot?${query}`, { signal: controller.signal })
        .then((res) => (res.ok ? res.json() : null))
        .then((body: Answer | null) => {
          if (!body) return;
          setAnswer(body);
          if (autoApply && body.problem?.nextAllowedAt) apply.current(body.problem.nextAllowedAt);
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [scheduledAt, ids, postId, autoApply]);

  if (!answer) return null;
  const next = answer.problem?.nextAllowedAt;
  return (
    <div data-testid="boosted-slot-hint">
      <p className="mt-1.5 text-xs text-themed-muted" data-testid="boosted-slot-summary">
        {answer.summary}
      </p>
      {answer.problem && (
        <p role="status" data-testid="boosted-slot-problem" className={WARNING_CLASS}>
          {answer.problem.message}
          {next && (
            <button
              type="button"
              onClick={() => onUseSlot(next)}
              className="ml-2 inline-flex min-h-[32px] items-center rounded-md border border-current px-2 font-medium underline-offset-2 hover:underline"
              data-testid="boosted-slot-use"
            >
              Use this slot
            </button>
          )}
        </p>
      )}
    </div>
  );
}
