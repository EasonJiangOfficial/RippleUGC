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
 * ═══ TWO KINDS OF CARD, ONE SHELL ═══════════════════════════════════════════
 * `kind: "add"` offers rows to CREATE and confirms through
 * `POST /api/posts/batch-plan`. `kind: "remove"` offers the creator's own empty
 * future rows to UN-PLAN and goes through the two per-row doors the planner
 * already uses: `DELETE /api/posts/[id]` and
 * `PATCH /api/posts/[id]/reference-video`. No new write door was added for
 * either, so no authorization rule is re-derived anywhere.
 *
 * ═══ EVERY ROW HAS A TICK BOX ═══════════════════════════════════════════════
 * "Get rid of some" is also something the creator does to the card itself. The
 * list is a control, not a receipt: untick a row and it is simply not sent.
 * Unticking everything disables the button rather than sending an empty press.
 *
 * ═══ A SECOND PRESS ON A REMOVAL CANNOT OVER-DELETE ═════════════════════════
 * There is no `batchRunId` on the removal path and none is needed. `DELETE`
 * answers 404 for a row that is already gone, which this card counts as
 * REMOVED rather than as an error, and the detach is an update to nulls. A row
 * can only be deleted once, so there is no duplicate for an idempotency key to
 * prevent.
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
 *
 * ═══ THE SUMMARY BLOCK — WHAT THE PRESS DOES, ABOVE THE BUTTON ══════════════
 * Restored from V2 (2026-08-26) after the catch-up merge took production's
 * simpler layout wholesale. Two rows, and BOTH are read off the values this
 * card will actually send:
 *
 *   • Campaign — `data.campaignId`, the id the confirm body carries, NAMED via
 *     the `campaignNames` map the panel already holds. An id the panel cannot
 *     name is reported as exactly that; the card never prints a raw id and
 *     never guesses a name.
 *   • Schedule — the span of the `scheduledAt` instants of the TICKED rows.
 *     Not a promise: those instants were computed server-side at proposal time
 *     and are posted back verbatim, so this line cannot drift from the door.
 *
 * ═══ THE THIRD ROW — `Stage` — IS BACK (2026-08-26) ═════════════════════════
 * It was dropped in the catch-up-merge repair under a four-part ruling: that
 * nothing SET a phase, nothing SERVED one, nothing WROTE one, and that `POSTED`
 * was not permanent anyway, so the row would have printed "Not started" for
 * every proposal that could exist and its warning would have been false. That
 * ruling was correct on the tree it was written against and is now stale on
 * three of its four legs. The pair-or-neither guard in
 * `__tests__/AskProposalCard.summary.test.tsx` is what caught the day it turned:
 *
 *   • SERVED. `GET /api/inspiration/ask/proposal/[id]` echoes
 *     `phase: proposal.phase ?? null`, and its own docblock now reads *"⛔ THE
 *     CARD MUST PRINT THIS BEFORE THE BUTTON"*.
 *   • WRITTEN. `POST /api/posts/batch-plan` takes `creativePhase` on its body
 *     (`z.enum(CREATIVE_PHASES).optional()`) and resolves it through `phaseRow`,
 *     V2's helper, which is back: a `POSTED` row is born
 *     `status: "PUBLISHED"`.
 *   • PERMANENT. `PUBLISHED` has an EMPTY user-transition list
 *     (lib/posts/status-transitions.ts), so a row born there cannot be moved
 *     back to `SCHEDULED` and Ripple can never publish it. Leg 4 of the old
 *     ruling was about `PATCH /api/posts/[id]`, which still writes
 *     `creativePhase` alone — but that is a DIFFERENT door and says nothing
 *     about a row this card mints.
 *
 * Only leg 1 survives: `worker/inspiration-ask.ts` still never calls
 * `normalizeProposalPhase`, so today the served phase is almost always null and
 * the row reads "Not started". That is a TRUE statement about where the rows
 * land, not a lie, and V2's reason for showing it at every stage holds: a row
 * that appears in a planner section the creator did not expect is a row they go
 * looking for. The warning sentence stays gated to `POSTED` alone.
 *
 * ⛔ AND THE CARD SENDS WHAT IT SHOWS. V2's card confirmed through the
 * `{ proposalId }` door, where the SERVER rebuilt the body from Redis and put
 * `proposal.phase` on it. This card posts the plain `{ batchRunId, items }`
 * body instead, which carries no phase — so restoring the row alone would have
 * printed "Posted" over a door that mints `NOT_STARTED`, the same lie the old
 * ruling refused, merely inverted. `creativePhase` is therefore on the confirm
 * body below, spread exactly like `campaignId`, and the Stage row is read off
 * the same value. Every row of this summary is a value the press actually
 * sends; that is the rule the block is built on and the row is not an
 * exception.
 */

import { useCallback, useEffect, useState } from "react";
import {
  ArrowUpRight,
  CalendarDays,
  Check,
  Compass,
  FileText,
  Play,
  Sparkles,
  Trash2,
} from "lucide-react";

import { RippleLoader } from "@/components/shadcn/ripple-loader";
// TYPE ONLY. `creative-phase.ts` is pure data and a value import would be safe,
// but nothing here needs one: the labels below are their own map, so importing
// the type keeps this file's runtime graph unchanged.
import type { CreativePhase } from "@/lib/planner/creative-phase";
import { selfHealingThumbUrl } from "@/lib/inspiration/thumbnail-proxy";
import { formatHandle } from "@/lib/platform-display";
import { notifyPlannerRefresh } from "@/lib/planner/refresh";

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
  /**
   * Where this video came from when retrieval had to fall back to find it —
   * "Phrasly deal · this week", "adapted from other niches · the last 30 days".
   * Absent when the tightest scope answered on its own; the chip is then not
   * rendered at all. See lib/inspiration/ask-fallback.ts.
   */
  rungLabel?: string | null;
}

/** One row the agent offers to un-plan, exactly as the read door serves it. */
interface RemovalItem {
  postId: string;
  scheduledAt: string;
  label: string;
  hasReference: boolean;
  action: "delete" | "detach";
}

interface AddResponse {
  status: "pending";
  /** Absent on a blob written by the deploy before removals shipped. */
  kind?: "add";
  proposalId: string;
  createdAt: string;
  campaignId: string | null;
  batchRunId: string;
  /**
   * The planner stage every confirmed row lands in, echoed by the read door.
   * `null`, or absent on a blob minted before the field existed, both mean the
   * column default (`NOT_STARTED`) — which is why the confirm body below
   * spreads it on truthiness rather than on `!== undefined`.
   */
  phase?: CreativePhase | null;
  items: ProposalItem[];
  /**
   * Retrieval PADDED rather than matched — the question's keywords hit
   * nothing and retrieval re-ran without them, the vector set fell below the
   * similarity floor, or the set hung on one low-signal caption word. See
   * lib/inspiration/ask-proposal.ts#AskAddProposal.widened. Absent on a blob
   * written before this shipped, which reads as `false`.
   */
  widened?: boolean;
  /** ONE sentence from `evaluateBatchPlan`, or null. Rendered verbatim. */
  blocked: string | null;
}

interface RemoveResponse {
  status: "pending";
  kind: "remove";
  proposalId: string;
  createdAt: string;
  items: RemovalItem[];
  blocked: string | null;
}

type ProposalResponse = AddResponse | RemoveResponse;

const isRemoval = (d: ProposalResponse): d is RemoveResponse =>
  d.kind === "remove";

/** The stable per-row key, and what the tick box is keyed on. */
const rowKey = (item: ProposalItem | RemovalItem): string =>
  "ref" in item ? item.ref : item.postId;

type BatchOutcome =
  | { ref: string; status: "planned"; postId: string; replayed?: boolean }
  | { ref: string; status: "failed"; message: string };

/** What the creator sees after the press. */
type ConfirmResult =
  | {
      kind: "add";
      planned: number;
      /** Rows created whose reference video could not be attached. */
      referenceFailures: number;
    }
  | {
      kind: "remove";
      /** Rows deleted. A 404 counts here: the row is gone either way. */
      removed: number;
      /** Rows that kept their slot and lost their reference video. */
      detached: number;
      /** Rows a publish in flight refused (409). */
      busy: number;
      /** Anything else that failed. */
      failed: number;
    };

/**
 * "Fri 22 Aug, 09:14" in the VIEWER'S OWN locale and zone.
 *
 * ⛳ The instants come from the server already computed, so this is pure
 * formatting — the card cannot print a date the confirm press will not send.
 */
/** "removed 2 rows and took…" -> "Removed 2 rows and took…". */
function sentenceCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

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

/**
 * Which UGC deal the rows land in.
 *
 * ⛳ A DEAL THE PANEL CANNOT NAME IS SAID PLAINLY. The creator learns a deal IS
 * involved and the card does not invent which one — and a raw cuid is never
 * shown, because an id on a confirm card is a question, not an answer.
 */
export function campaignLabel(
  campaignId: string | null,
  names: Readonly<Record<string, string>> | undefined,
): string {
  if (!campaignId) return "Not tied to a UGC deal";
  return names?.[campaignId] ?? "One of your UGC deals";
}

/**
 * The Stage row's value — the planner section these rows land in.
 *
 * Sentence case, matching the planner's own phase pills, so the creator reads
 * the same word here that they will see on the row afterwards.
 *
 * Restored from V2 (d797a53da) unchanged, labels included.
 */
const PHASE_LABELS: Readonly<Record<CreativePhase, string>> = {
  NOT_STARTED: "Not started",
  FILMING: "Filming",
  EDITING: "Editing",
  FEEDBACK: "Feedback",
  ERROR: "Publish error",
  POSTED: "Posted",
};

export function phaseLabel(phase: CreativePhase | null | undefined): string {
  return PHASE_LABELS[phase ?? "NOT_STARTED"];
}

/**
 * ⛔ THE ONE SENTENCE THIS CARD OWES THE CREATOR, and the reason the Stage row
 * exists at all.
 *
 * Every other stage is a label they can change in a click. `POSTED` is not: the
 * confirm door writes those rows as already published (`phaseRow`,
 * app/api/posts/batch-plan/route.ts) precisely so Ripple can never post a video
 * the creator already posted themselves — and that is permanent, because
 * `PUBLISHED` has an empty user-transition list. A creator who pressed confirm
 * without reading this would find rows they cannot schedule.
 *
 * Returned as a whole string, and rendered only for POSTED: a warning shown
 * beside every stage is a warning nobody reads by the third time.
 *
 * Restored from V2 (d797a53da). The sentence is V2's, verbatim.
 */
export function phaseConsequence(
  phase: CreativePhase | null | undefined,
): string | null {
  if (phase !== "POSTED") return null;
  return "These go in as already posted, so Ripple will not post them for you. That cannot be undone on these rows.";
}

/**
 * The Schedule row's value — the span of the slots the press will send.
 *
 * ⛳ DERIVED FROM THE INSTANTS THEMSELVES, never from a cadence description.
 * The server computed these at proposal time and the confirm body posts them
 * back unchanged, so the only way this line can be wrong is if the rows are.
 * Follows the tick boxes, because the tick boxes are what decide the batch.
 */
export function scheduleSummary(items: readonly ProposalItem[]): string {
  const slots = items
    .map((i) => i.scheduledAt)
    .filter((s) => !Number.isNaN(new Date(s).getTime()))
    .sort();
  if (slots.length === 0) return "No rows selected";
  const first = formatSlot(slots[0]!);
  if (slots.length === 1) return first;
  return `${first} – ${formatSlot(slots[slots.length - 1]!)}`;
}

export interface AskProposalCardProps {
  /** The opaque id the agent handed back. The card fetches everything else. */
  proposalId: string;
  /**
   * `campaignId -> display name`, built by the panel from the `/api/campaigns`
   * list it already fetched for its suggestion chips. A MAP rather than a
   * resolved name because the panel does not learn which deal is involved until
   * this card's own fetch answers. A miss is said plainly — see `campaignLabel`.
   */
  campaignNames?: Readonly<Record<string, string>>;
}

export function AskProposalCard({
  proposalId,
  campaignNames,
}: AskProposalCardProps) {
  const [data, setData] = useState<ProposalResponse | null>(null);
  const [loading, setLoading] = useState(true);
  /** A dead proposal, or a refusal from the write door. ONE sentence, always. */
  const [gone, setGone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<ConfirmResult | null>(null);
  /**
   * Which rows the press will act on. Every row starts ticked — the agent was
   * asked for this list, so the default is "all of it"; unticking is the
   * creator editing the answer, not opting in to it.
   */
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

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
        setSelected(new Set((body?.items ?? []).map(rowKey)));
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

  const toggle = useCallback((key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  /**
   * ⛳ THE REMOVAL PRESS — sequential, through the doors that already exist.
   *
   * `DELETE /api/posts/[id]` owns the publish-in-flight lock, the auto-shell
   * soft-cancel, the BullMQ job removal and the review-link revocation. A 404
   * means the row is already gone, which is the outcome asked for, so it counts
   * as REMOVED. A 409 means a publish is in flight; it is counted and reported
   * as ONE sentence while the remaining rows still run.
   */
  const removeRows = useCallback(
    async (items: readonly RemovalItem[]) => {
      let removed = 0;
      let detached = 0;
      let busy = 0;
      let failed = 0;
      for (const item of items) {
        const url =
          item.action === "detach"
            ? `/api/posts/${encodeURIComponent(item.postId)}/reference-video`
            : `/api/posts/${encodeURIComponent(item.postId)}?emptyOnly=1`;
        try {
          const res = await fetch(url, {
            method: item.action === "detach" ? "PATCH" : "DELETE",
            ...(item.action === "detach"
              ? {
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ type: null, referenceVideoId: null }),
                }
              : {}),
          });
          if (res.ok || res.status === 404) {
            if (item.action === "detach") detached += 1;
            else removed += 1;
            notifyPlannerRefresh();
          } else if (res.status === 409) {
            busy += 1;
          } else {
            failed += 1;
          }
        } catch {
          failed += 1;
        }
      }
      setResult({ kind: "remove", removed, detached, busy, failed });
    },
    [],
  );

  const confirm = useCallback(async () => {
    if (!data || confirming) return;
    setConfirming(true);
    setError(null);
    try {
      if (isRemoval(data)) {
        await removeRows(data.items.filter((i) => selected.has(i.postId)));
        return;
      }
      // ── The rows ────────────────────────────────────────────────────────
      // `batchRunId` is the SERVER'S, unchanged. See the module docblock.
      //
      // ⚠️ RE-PRESSING WITH MORE ROWS TICKED THAN LAST TIME DOES MINT THE NEWLY
      // TICKED ONES, and that is correct: the card is a live control and the
      // creator changed their mind. The rows confirmed by the first press still
      // replay under the same `batchRunId` rather than duplicating.
      const picked = data.items.filter((i) => selected.has(i.ref));
      const res = await fetch("/api/posts/batch-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          batchRunId: data.batchRunId,
          ...(data.campaignId ? { campaignId: data.campaignId } : {}),
          // ⛳ THE VALUE THE STAGE ROW PRINTS, ON THE BODY THAT PRINTS IT.
          // The door resolves this through `phaseRow`, so `POSTED` mints
          // `status: "PUBLISHED"` and the consequence sentence above the button
          // is true. Omitted when null/absent so the door takes its own
          // default — the same truthiness spread `campaignId` gets.
          ...(data.phase ? { creativePhase: data.phase } : {}),
          items: picked.map((i) => ({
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
      for (const item of picked) {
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

      setResult({
        kind: "add",
        planned: plannedByRef.size,
        referenceFailures,
      });
      if (plannedByRef.size > 0) notifyPlannerRefresh();
    } catch {
      // The rows may exist — a retry replays them rather than duplicating.
      setError(
        "Lost the connection before these were confirmed. Press again: it will not create a second copy.",
      );
    } finally {
      setConfirming(false);
    }
  }, [data, confirming, selected, removeRows]);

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
        {result.kind === "add" ? (
          <p className="flex items-center gap-2 text-sm font-medium text-themed">
            <Check className="h-4 w-4 text-[var(--color-success)]" aria-hidden />
            Added {result.planned} {result.planned === 1 ? "row" : "rows"} to
            your planner
          </p>
        ) : (
          <p className="flex items-center gap-2 text-sm font-medium text-themed">
            <Check className="h-4 w-4 text-[var(--color-success)]" aria-hidden />
            {sentenceCase(
              [
                result.removed > 0
                  ? `removed ${result.removed} ${result.removed === 1 ? "row" : "rows"}`
                  : null,
                result.detached > 0
                  ? `took the reference video off ${result.detached} ${result.detached === 1 ? "row" : "rows"}`
                  : null,
              ]
                .filter(Boolean)
                .join(" and ") || "nothing was changed",
            )}
          </p>
        )}
        {result.kind === "add" && result.referenceFailures > 0 && (
          <p className="mt-1.5 text-xs text-themed-dim">
            {result.referenceFailures}{" "}
            {result.referenceFailures === 1 ? "row" : "rows"} could not get the
            reference video attached. The {result.referenceFailures === 1 ? "row is" : "rows are"}{" "}
            there; add the reference from the planner.
          </p>
        )}
        {result.kind === "remove" && result.busy > 0 && (
          <p className="mt-1.5 text-xs text-themed-dim">
            {result.busy} {result.busy === 1 ? "row is" : "rows are"} being
            published right now, so {result.busy === 1 ? "it was" : "they were"}{" "}
            left alone.
          </p>
        )}
        {result.kind === "remove" && result.failed > 0 && (
          <p className="mt-1.5 text-xs text-themed-dim">
            {result.failed} {result.failed === 1 ? "row" : "rows"} could not be
            changed. Open the planner and try there.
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

  const count = selected.size;

  if (isRemoval(data)) {
    return (
      <div
        data-testid="ask-removal-card"
        className="rounded-xl border border-themed surface-secondary p-3.5"
      >
        <p className="flex items-center gap-2 text-sm font-medium text-themed">
          <Trash2 className="h-4 w-4 text-[var(--color-primary)]" aria-hidden />
          Remove {data.items.length}{" "}
          {data.items.length === 1 ? "row" : "rows"} from your planner
        </p>

        <ul className="mt-3 space-y-2">
          {data.items.map((item) => (
            <li
              key={item.postId}
              className="flex items-center gap-3 rounded-lg border border-themed surface-card p-2"
            >
              <input
                type="checkbox"
                checked={selected.has(item.postId)}
                onChange={() => toggle(item.postId)}
                aria-label={`${item.action === "detach" ? "Take the reference video off" : "Remove"} the row on ${formatSlot(item.scheduledAt)}`}
                className="h-4 w-4 shrink-0 accent-[var(--color-primary)]"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-themed">
                  {item.label || "Untitled row"}
                </p>
                <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-themed-dim">
                  <span className="inline-flex items-center gap-1">
                    <CalendarDays className="h-3 w-3" aria-hidden />
                    {formatSlot(item.scheduledAt)}
                  </span>
                  <span>
                    {item.action === "detach"
                      ? "Keeps the row, drops the reference video"
                      : "Removes the row"}
                  </span>
                </p>
              </div>
            </li>
          ))}
        </ul>

        {error && (
          <p
            role="alert"
            className="mt-3 rounded-lg border border-[color-mix(in_srgb,var(--color-danger)_40%,transparent)] px-3 py-2 text-sm text-themed"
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
            disabled={confirming || count === 0}
            className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-[var(--color-primary)] px-3.5 py-2 text-sm font-medium text-[var(--color-primary-foreground)] transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {confirming && (
              <RippleLoader
                variant="inline"
                hideLabel
                color="current"
                label="Removing"
              />
            )}
            {confirming ? "Removing…" : `Confirm remove ${count}`}
          </button>
          <p className="text-xs text-themed-dim">
            This removes empty rows or takes reference videos off existing
            rows. Nothing is changed until you press Confirm.
          </p>
        </div>
      </div>
    );
  }

  return (
    // `ask-proposal-card` / `ask-proposal-confirm` below are the two hooks
    // `__tests__/AskPanel-proposal-marker` uses to prove the [[ripple-proposal]]
    // marker is stripped from the prose AND summons this card. Production's
    // rebuild of this component dropped them (the marker guard shipped on the
    // V2 branch, against the older card); they are test hooks only.
    <div
      data-testid="ask-proposal-card"
      className="rounded-xl border border-themed surface-secondary p-3.5"
    >
      <p className="flex items-center gap-2 text-sm font-medium text-themed">
        <Sparkles className="h-4 w-4 text-themed-dim" aria-hidden />
        Add {count} {count === 1 ? "row" : "rows"} to your planner
      </p>

      {/* ⛳ WHAT THE PRESS DOES, ABOVE THE BUTTON AND NEVER BEHIND A TOGGLE.
          A two-column GRID rather than a stack of flex rows: at 390px the
          schedule value wraps, and with flex rows the continuation line hangs
          under the LABEL instead of under its own value. A fixed label column
          keeps every value on one left edge. */}
      <dl
        data-testid="ask-proposal-summary"
        className="mt-2.5 grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-1 text-xs leading-relaxed"
      >
        <dt className="text-themed-dim">UGC deal</dt>
        <dd className="text-themed" data-testid="ask-proposal-campaign">
          {campaignLabel(data.campaignId, campaignNames)}
        </dd>
        <dt className="text-themed-dim">Schedule</dt>
        <dd className="text-themed" data-testid="ask-proposal-schedule">
          {scheduleSummary(data.items.filter((i) => selected.has(i.ref)))}
        </dd>
        {/* WHICH PLANNER SECTION THESE LAND IN. Shown for every stage, not just
            the interesting ones: a row that appears in a section the creator
            did not expect is a row they go looking for. `POSTED` additionally
            gets the consequence sentence below, because it is the only stage
            that also decides whether Ripple may ever publish the row. */}
        <dt className="text-themed-dim">Stage</dt>
        <dd className="text-themed" data-testid="ask-proposal-phase">
          {phaseLabel(data.phase)}
        </dd>
      </dl>

      {/* ⛔ THE POSTED CONSEQUENCE — ABOVE THE BUTTON, NEVER BEHIND A TOGGLE.
          The only irreversible thing this card can do, so it gets the one piece
          of colour on the panel and a `role="note"` rather than a quiet grey
          line under the summary.

          ⚠️ `color-mix`, NOT `bg-[var(--color-warning)]/8`. Tailwind 3.4
          compiles the slash form against a CSS variable to ZERO CSS, silently.
          Tokens, not palette literals, so the note is theme-aware without a
          `dark:` twin. */}
      {phaseConsequence(data.phase) && (
        <p
          role="note"
          data-testid="ask-proposal-phase-consequence"
          className="mt-2 rounded-md border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_7%,transparent)] px-2.5 py-1.5 text-xs leading-relaxed text-themed"
        >
          {phaseConsequence(data.phase)}
        </p>
      )}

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
              <input
                type="checkbox"
                checked={selected.has(item.ref)}
                onChange={() => toggle(item.ref)}
                aria-label={`Add the row on ${formatSlot(item.scheduledAt)}`}
                className="h-4 w-4 shrink-0 accent-[var(--color-primary)]"
              />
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
                  {/* The creator must be able to SEE that four of these seven
                      rows came from a different niche without reading the
                      answer above the card. */}
                  {item.rungLabel && (
                    <span className="inline-flex items-center gap-1">
                      <Compass className="h-3 w-3" aria-hidden />
                      {item.rungLabel}
                    </span>
                  )}
                </p>
              </div>
            </li>
          );
        })}
      </ul>

      {/* ⛳ THE WIDENING IS DISCLOSED ON THE CARD, NOT ONLY IN THE ANSWER.
          Retrieval never returns empty: when nothing matches it re-runs
          without the keyword predicates and hands back the top of whatever is
          in scope. The model is told to open with that, but the model writes
          the prose and the CARD is what gets pressed — and pressing schedules
          these rows for posting. Owner report 2026-08-24: seven rows arrived
          looking like ordinary picks when not one of them matched the
          question. A disclosed wider set is fine; an undisclosed one is the
          bug. Not a refusal — the button stays live, because "here is the
          closest thing we have" is a legitimate answer once it is labelled. */}
      {!isRemoval(data) && data.widened && (
        <p
          role="status"
          className="mt-3 rounded-lg border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] px-3 py-2 text-sm text-themed"
          style={{
            backgroundColor:
              "color-mix(in srgb, var(--color-warning) 12%, transparent)",
          }}
        >
          Nothing in your library matched what you asked for, so these are the
          top videos in scope rather than matches. Check them before you add
          them.
        </p>
      )}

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
          data-testid="ask-proposal-confirm"
          onClick={() => void confirm()}
          disabled={confirming || count === 0 || Boolean(data.blocked)}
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
