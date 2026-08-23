"use client";

/**
 * AskProposalCard — THE ONE ACTION THE RESEARCH AGENT CAN TAKE.
 *
 * ═══ THE GAP THIS CLOSES ════════════════════════════════════════════════════
 * The owner asked the agent twice to put videos in the planner and got
 * INSTRUCTIONS FOR DOING IT BY HAND both times: open Auto Poster, click Add
 * reference video, drag the card. It answered a request to act with a
 * description of how to act. This card is the act — the agent answers, then
 * offers a list of rows, and the creator presses once.
 *
 * ═══ NOTHING IS WRITTEN UNTIL CONFIRM ═══════════════════════════════════════
 * A proposal is a suggestion sitting in Redis for an hour, not a pending write.
 * This component only READS it (`GET /api/inspiration/ask/proposal/[id]`) until
 * the creator presses.
 *
 * ═══ TWO PRESSES CANNOT MAKE TWO SETS OF ROWS ═══════════════════════════════
 * Confirm posts to `POST /api/posts/batch-plan` with the `batchRunId` the
 * SERVER minted when the proposal was created and re-serves on every read. That
 * route claims `(userId, flow, batchRunId, ref)` under a database unique index
 * in the same transaction as each row, so a double press, a second tab, or a
 * retry after a dropped response all return the ORIGINAL rows, flagged
 * `replayed`. The disabled button is a courtesy; the unique index is the
 * guarantee.
 *
 * ═══ THE REFERENCE VIDEO IS ATTACHED AFTER THE ROW EXISTS ═══════════════════
 * `POST /api/posts/batch-plan` mints rows and does not carry a reference video
 * — by design; it is the manual batch composer's door and another agent owns
 * it. So each created row is then handed its reference by
 * `PATCH /api/posts/[id]/reference-video`, the door the planner already uses.
 * That PATCH is what fills the row's script and caption FROM THE SOURCE ROW,
 * which is also why no model-written text ever reaches a planner row.
 *
 * A reference that fails to attach leaves a real, usable planner row and is
 * REPORTED rather than swallowed. Re-pressing is safe: the rows replay and the
 * attach is idempotent (same post, same reference, same result).
 *
 * ⚠️ THERE IS NO COST, NO CREDIT, AND NO BALANCE ON THIS PATH. V2's card said
 * "0 credits now" above the button. Main has no per-row charge and credits are
 * permanently forbidden here, so the affordance is DELETED rather than blanked
 * — a zeroed price still teaches a creator that a price exists.
 */

import { useCallback, useEffect, useState } from "react";
import {
  ArrowUpRight,
  CalendarDays,
  Check,
  FileText,
  Play,
  Sparkles,
} from "lucide-react";

import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import { formatHandle } from "@/lib/platform-display";

/** One proposed row, exactly as the read door serves it. */
interface ProposalItem {
  ref: string;
  scheduledAt: string;
  referenceType: "TREND_VIDEO" | "PUBLIC_CREATOR_VIDEO" | null;
  referenceId: string | null;
  handle: string | null;
  thumbnailUrl: string | null;
  postUrl: string | null;
  postedAt: string | null;
  hasScript: boolean;
}

interface ProposalResponse {
  status: "pending";
  proposalId: string;
  createdAt: string;
  campaignId: string | null;
  batchRunId: string;
  items: ProposalItem[];
  /** ONE sentence from `evaluateBatchPlan`, or null. Rendered verbatim. */
  blocked: string | null;
}

type BatchOutcome =
  | { ref: string; status: "planned"; postId: string; replayed?: boolean }
  | { ref: string; status: "failed"; message: string };

/** What the creator sees after the press. */
interface ConfirmResult {
  planned: number;
  /** Rows created whose reference video could not be attached. */
  referenceFailures: number;
}

/**
 * "Fri 22 Aug, 09:14" in the VIEWER'S OWN locale and zone.
 *
 * ⛳ The instants come from the server already computed, so this is pure
 * formatting — the card cannot print a date the confirm press will not send.
 */
function formatSlot(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function AskProposalCard({ proposalId }: { proposalId: string }) {
  const [data, setData] = useState<ProposalResponse | null>(null);
  const [loading, setLoading] = useState(true);
  /** A dead proposal, or a refusal from the write door. ONE sentence, always. */
  const [gone, setGone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<ConfirmResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/inspiration/ask/proposal/${encodeURIComponent(proposalId)}`,
        );
        const body = (await res.json().catch(() => null)) as
          | (ProposalResponse & { error?: string })
          | null;
        if (cancelled) return;
        if (!res.ok) {
          // 410 carries the store's own sentence, which already offers the
          // re-ask. Anything else is an unexpected failure and says so.
          setGone(
            body?.error ??
              "This suggestion could not be loaded, so nothing was added.",
          );
          return;
        }
        setData(body);
      } catch {
        if (!cancelled) {
          setGone("This suggestion could not be loaded, so nothing was added.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [proposalId]);

  const confirm = useCallback(async () => {
    if (!data || confirming) return;
    setConfirming(true);
    setError(null);
    try {
      // ── The rows ────────────────────────────────────────────────────────
      // `batchRunId` is the SERVER'S, unchanged. See the module docblock.
      const res = await fetch("/api/posts/batch-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          batchRunId: data.batchRunId,
          ...(data.campaignId ? { campaignId: data.campaignId } : {}),
          items: data.items.map((i) => ({
            ref: i.ref,
            scheduledAt: i.scheduledAt,
          })),
        }),
      });
      const body = (await res.json().catch(() => null)) as {
        outcomes?: BatchOutcome[];
        error?: unknown;
      } | null;

      if (!res.ok) {
        // ⛳ ONE MESSAGE, NEVER TWENTY. The route refuses a batch as one thing
        // and answers with one sentence naming the shortfall; showing a row of
        // per-item errors instead would delete the only actionable thing on
        // screen.
        setError(
          typeof body?.error === "string"
            ? body.error
            : "Couldn't add these rows. Nothing was created.",
        );
        return;
      }

      const outcomes = body?.outcomes ?? [];
      const plannedByRef = new Map(
        outcomes
          .filter(
            (o): o is Extract<BatchOutcome, { status: "planned" }> =>
              o.status === "planned",
          )
          .map((o) => [o.ref, o.postId]),
      );

      // ── The reference videos ────────────────────────────────────────────
      // Sequential: at most 20 small PATCHes, and a burst of parallel writes
      // against the same creator's rows buys nothing but rate-limit risk.
      let referenceFailures = 0;
      for (const item of data.items) {
        const postId = plannedByRef.get(item.ref);
        if (!postId || !item.referenceType || !item.referenceId) continue;
        try {
          const attach = await fetch(
            `/api/posts/${encodeURIComponent(postId)}/reference-video`,
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                type: item.referenceType,
                referenceVideoId: item.referenceId,
              }),
            },
          );
          if (!attach.ok) referenceFailures += 1;
        } catch {
          referenceFailures += 1;
        }
      }

      setResult({ planned: plannedByRef.size, referenceFailures });
    } catch {
      // The rows may exist — a retry replays them rather than duplicating.
      setError(
        "Lost the connection before these were confirmed. Press again: it will not create a second copy.",
      );
    } finally {
      setConfirming(false);
    }
  }, [data, confirming]);

  // ── States ──────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-themed surface-secondary px-3 py-2.5 text-sm text-themed-dim">
        <RippleLoader variant="inline" hideLabel color="current" label="Loading" />
        <span>Getting the suggested rows…</span>
      </div>
    );
  }

  if (gone) {
    return (
      <div
        role="status"
        className="rounded-xl border border-themed surface-secondary px-3 py-2.5 text-sm text-themed-dim"
      >
        {gone}
      </div>
    );
  }

  if (!data) return null;

  if (result) {
    return (
      <div
        role="status"
        className="rounded-xl border border-themed surface-secondary p-3.5"
      >
        <p className="flex items-center gap-2 text-sm font-medium text-themed">
          <Check className="h-4 w-4 text-[var(--color-success)]" aria-hidden />
          Added {result.planned} {result.planned === 1 ? "row" : "rows"} to your
          planner
        </p>
        {result.referenceFailures > 0 && (
          <p className="mt-1.5 text-xs text-themed-dim">
            {result.referenceFailures}{" "}
            {result.referenceFailures === 1 ? "row" : "rows"} could not get the
            reference video attached. The {result.referenceFailures === 1 ? "row is" : "rows are"}{" "}
            there; add the reference from the planner.
          </p>
        )}
        <a
          href="/posts"
          className="mt-2.5 inline-flex items-center gap-1 text-sm font-medium text-[var(--link)] hover:underline"
        >
          Open the planner
          <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
        </a>
      </div>
    );
  }

  const count = data.items.length;

  return (
    <div className="rounded-xl border border-themed surface-secondary p-3.5">
      <p className="flex items-center gap-2 text-sm font-medium text-themed">
        <Sparkles className="h-4 w-4 text-[var(--link)]" aria-hidden />
        Add {count} {count === 1 ? "row" : "rows"} to your planner
      </p>

      <ul className="mt-3 space-y-2">
        {data.items.map((item) => {
          const thumb =
            item.referenceId && item.referenceType
              ? selfHealingThumbUrl(
                  item.referenceId,
                  item.referenceType,
                  item.thumbnailUrl,
                )
              : null;
          return (
            <li
              key={item.ref}
              className="flex items-center gap-3 rounded-lg border border-themed surface-card p-2"
            >
              <div className="h-12 w-9 shrink-0 overflow-hidden rounded surface-secondary">
                {thumb ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={thumb}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center">
                    <Play className="h-3.5 w-3.5 text-themed-dim" aria-hidden />
                  </div>
                )}
              </div>
              <div className="min-w-0 flex-1">
                {/* A link to the source video, so the creator can check what
                    they are about to plan BEFORE they press. */}
                {item.postUrl ? (
                  <a
                    href={item.postUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block truncate text-sm text-themed hover:underline"
                  >
                    {item.handle ? formatHandle(item.handle) : "Reference video"}
                  </a>
                ) : (
                  <p className="truncate text-sm text-themed">
                    {item.handle ? formatHandle(item.handle) : "Reference video"}
                  </p>
                )}
                <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-themed-dim">
                  <span className="inline-flex items-center gap-1">
                    <CalendarDays className="h-3 w-3" aria-hidden />
                    {formatSlot(item.scheduledAt)}
                  </span>
                  {item.hasScript && (
                    <span className="inline-flex items-center gap-1">
                      <FileText className="h-3 w-3" aria-hidden />
                      Script ready
                    </span>
                  )}
                </p>
              </div>
            </li>
          );
        })}
      </ul>

      {/* ⛳ THE REFUSAL IS SHOWN BEFORE THE BUTTON, NOT AFTER IT, and it is the
          write door's OWN sentence — computed by `evaluateBatchPlan` on the
          real gate when this card was read. Never re-worded, never split. */}
      {data.blocked && (
        <p
          role="alert"
          className="mt-3 rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] px-3 py-2 text-sm text-themed"
          style={{
            backgroundColor:
              "color-mix(in srgb, var(--color-warning) 12%, transparent)",
          }}
        >
          {data.blocked}
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="mt-3 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] px-3 py-2 text-sm text-themed"
          style={{
            backgroundColor:
              "color-mix(in srgb, var(--color-danger) 12%, transparent)",
          }}
        >
          {error}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <button
          type="button"
          onClick={() => void confirm()}
          disabled={confirming || Boolean(data.blocked)}
          className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-[var(--color-primary)] px-3.5 py-2 text-sm font-medium text-[var(--color-primary-foreground)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {confirming && (
            <RippleLoader
              variant="inline"
              hideLabel
              color="current"
              label="Adding"
            />
          )}
          {confirming ? "Adding…" : `Add ${count} to planner`}
        </button>
        <p className="text-xs text-themed-dim">
          Nothing is added until you press.
        </p>
      </div>
    </div>
  );
}
