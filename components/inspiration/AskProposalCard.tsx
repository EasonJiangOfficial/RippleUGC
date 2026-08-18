"use client";

/**
 * AskProposalCard — the CONFIRM BUTTON. The agent proposes planner rows; this
 * card is where a human agrees to them.
 *
 * Owner, 2026-08-16: *"instead of the agent doing it automatically there's a
 * button that pops up in the agent interface that confirms adding rows,
 * deleting rows, changing rows, etc"*.
 *
 * ═══ THE BLAST RADIUS IS ON SCREEN BEFORE THE CLICK ════════════════════════
 * A confirm button whose consequences are off screen is not a confirmation, it
 * is a dare. So everything the press will do is painted above it: how many
 * rows, which campaign, the date range the videos come from, and then every
 * single row (thumbnail, handle, date, whether a script was found). Nothing is
 * behind a "show details" toggle, because the details ARE the confirmation.
 *
 * ═══ IT SAYS "0 CREDITS NOW", OUT LOUD ══════════════════════════════════════
 * These rows genuinely cost nothing at creation. The charge falls later, when
 * the creator actually schedules one. Saying nothing about credits reads as
 * "unknown", and an unknown price is scarier than a zero, so the zero is
 * stated rather than implied.
 *
 * ═══ SUBTRACTION ONLY ═══════════════════════════════════════════════════════
 * Every row has an un-tick box and nothing else. No adding, no editing. That is
 * not a simplification, it is the security model: `POST /api/posts/batch-plan`
 * ran every guard (ownership, entitlement, linked accounts, volume) over the
 * WHOLE stored proposal, so removing rows cannot widen the blast radius, while
 * anything the client could ADD would arrive unguarded. The server refuses any
 * `exclude` ref it does not hold, so a stale un-tick fails loudly.
 *
 * ═══ THE LOCK IS A REF, NOT STATE ═══════════════════════════════════════════
 * `setState` is async. Two clicks inside one frame both read the old state and
 * both pass a state-only guard, which is two confirms and, but for the server's
 * `SET NX` claim, two sets of rows. `submittingRef` is checked and set
 * synchronously in the same tick, so the second click returns before it can
 * fetch. Same pattern as AddToPlannerSlideout.tsx, for the same reason.
 *
 * ═══ ⛔ NO RETRY THAT IS A GUARANTEED NO-OP ═════════════════════════════════
 * AddToPlannerSlideout already encodes this rule (its transcribe button is
 * disabled once the ASR budget is spent, rather than offering a press that can
 * only fail). It binds here HARDER than the obvious design suggests, and the
 * reason is in the server, not in taste:
 *
 *   `finishConfirm` (app/api/posts/batch-plan/route.ts) calls
 *   `markAskProposalApplied` UNCONDITIONALLY once the rows commit. From that
 *   moment the proposal reads `"applied"`, and every later confirm is answered
 *   from the RECORDED SUMMARY before the exclude list is even looked at.
 *
 * So after a partial apply, pressing this door again mints nothing, ever. The
 * route says so itself, on the `retryable` field it returns: *"WHAT A RETRY
 * WOULD RE-RUN, NOT WHAT THIS DOOR CAN RE-RUN ... The recovery for a transient
 * failure here is a fresh proposal, not a second click."* A "Retry the 3"
 * button on a partial result would therefore be a button that is guaranteed to
 * do nothing, dressed as a recovery. The partial state instead NAMES the three
 * with the server's own reason for each and says what actually works: ask
 * again. See {@link canRetry} for the one case where a retry is real.
 *
 * ═══ WHY IT FETCHES ITS OWN STATE ═══════════════════════════════════════════
 * The browser holds an opaque id and never the list (see
 * lib/inspiration/ask-proposal.ts). `GET /api/inspiration/ask/proposal/[id]`
 * exists precisely so a reload, or a second tab, learns the proposal was
 * already confirmed by the other one. Rendering an ALREADY-APPLIED proposal as
 * a fresh success is the specific lie this card must never tell, so "applied"
 * arriving from the read door and "applied" arriving as a replay from the write
 * door land on the same copy: already added.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Check, Clock, ListPlus } from "lucide-react";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
// Pure constants module, no Prisma — already imported by the batch composer's
// client components for the same reason.
import { DEFAULT_BATCH_INTERVAL_HOURS } from "@/lib/planner/batch-plan";
// TYPE ONLY. `ask-proposal.ts` imports Redis, so a value import here would drag
// it into the browser bundle; `import type` is erased at compile.
import type {
  AskProposalItem,
  AskProposalSchedule,
} from "@/lib/inspiration/ask-proposal";
// Type only as well, though for a weaker reason: `creative-phase.ts` is pure
// data and would be safe to import as a value — nothing here needs one.
import type { CreativePhase } from "@/lib/planner/creative-phase";

// ─── Wire shapes (read only, never constructed here) ────────────────────────

/** `GET /api/inspiration/ask/proposal/[id]`, 200 body. */
type ProposalReadWire =
  | {
      status: "pending";
      campaignId: string | null;
      /** Absent on a proposal stored before the field existed — read as null. */
      schedule?: AskProposalSchedule | null;
      /** Same absence rule as `schedule`. Null means the column default. */
      phase?: CreativePhase | null;
      items: AskProposalItem[];
    }
  | { status: "applying" }
  | { status: "applied"; createdPostIds: string[]; skippedRefs: string[] };

/** One item's outcome, as `POST /api/posts/batch-plan` reports it. */
interface OutcomeWire {
  ref: string;
  status: "planned" | "failed";
  message?: string;
}

/** `POST /api/posts/batch-plan`, 200 body. `outcomes` is absent on a REPLAY. */
interface ConfirmWire {
  applied?: boolean;
  createdPostIds?: string[];
  skippedRefs?: string[];
  outcomes?: OutcomeWire[];
}

// ─── Card state ─────────────────────────────────────────────────────────────

/** A failure the card names, with the server's own sentence for it. */
interface NamedFailure {
  ref: string;
  handle: string | null;
  message: string;
}

type CardState =
  /** The read door has not answered yet. Not one of the six; it precedes them. */
  | { kind: "loading" }
  | {
      kind: "pending";
      campaignId: string | null;
      schedule: AskProposalSchedule | null;
      phase: CreativePhase | null;
      items: AskProposalItem[];
    }
  /**
   * A confirm is in flight (ours, or another tab's, reported as 409).
   *
   * ⚠️ IT CARRIES `campaignId` AND `kept`, AND THAT IS NOT TIDINESS. Freezing
   * only the item list dropped the campaign, so the header flipped from
   * "Phrasly" to "Not tied to a campaign" at the exact moment the rows were
   * being written INTO Phrasly. Caught in a screenshot and by nothing else:
   * every assertion was about the pending state. An in-flight card has to say
   * what is being done, not a degraded version of it.
   */
  | {
      kind: "applying";
      campaignId: string | null;
      /** Frozen for the same reason `campaignId` is — see the note above. */
      schedule: AskProposalSchedule | null;
      /**
       * Frozen for the same reason again, and here it matters most: dropping it
       * mid-confirm would flip the Stage row from "Posted" to "Not started" at
       * the exact moment rows are being written as already-published.
       */
      phase: CreativePhase | null;
      items: AskProposalItem[];
      /** How many of `items` this confirm actually sent. */
      kept: number;
      note: string | null;
    }
  /**
   * Every kept row landed. `replay` distinguishes "this press added them" from
   * "they were already added before this press", which is the whole point of
   * the read door.
   */
  | { kind: "applied"; added: number; replay: boolean }
  /** Some landed, some did not, and the ones that did not are named. */
  | { kind: "partial"; added: number; failures: NamedFailure[] }
  /** The server's one plain sentence for a dead proposal. */
  | { kind: "expired"; message: string }
  /** The server refused, verbatim. `transient` is the ONLY route back to a button. */
  | { kind: "failed"; message: string; transient: boolean };

// ─── Small pure helpers ─────────────────────────────────────────────────────

/**
 * A short date, or null when the source row carried none. Built as a whole
 * STRING rather than interpolated next to JSX text: Next compiles JSX with SWC,
 * which drops the leading space of a text node that follows an expression and
 * wraps to a new line, so `{n} rows` can render as "20rows" in the browser
 * while passing every test. Every number-plus-word string in this file is
 * assembled in JS for that reason.
 */
function shortDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** "Posted 3 Aug to 14 Aug", "Posted 3 Aug", or the honest absence. */
export function proposalDateRange(items: readonly AskProposalItem[]): string {
  const times = items
    .map((i) => (i.postedAt ? new Date(i.postedAt).getTime() : NaN))
    .filter((t) => !Number.isNaN(t));
  if (times.length === 0) return "No post dates on these";
  const first = shortDate(new Date(Math.min(...times)).toISOString());
  const last = shortDate(new Date(Math.max(...times)).toISOString());
  return first === last ? `Posted ${first}` : `Posted ${first} to ${last}`;
}

function rowWord(n: number): string {
  return n === 1 ? "row" : "rows";
}

/**
 * "3 of 4 have scripts". The proposal carries `hasScript` per item precisely so
 * this can be true — a card that said "no script" about every video would be
 * worse than no card.
 */
export function scriptTally(items: readonly AskProposalItem[]): string {
  const withScript = items.filter((i) => i.hasScript).length;
  if (items.length === 0) return "None";
  if (withScript === items.length) return `All ${items.length} have scripts`;
  if (withScript === 0) return "None have scripts yet";
  return `${withScript} of ${items.length} have scripts`;
}

/**
 * ⛳ WHAT THE CONFIRM DOOR DOES WHEN NO SCHEDULE WAS ASKED FOR, not a schedule
 * the creator picked. `expandProposalItems` (app/api/posts/batch-plan/route.ts)
 * falls back to spreading the rows from `now + 1 hour` at
 * `DEFAULT_BATCH_INTERVAL_HOURS` spacing, and this line is built from the same
 * exported constant it schedules with, so it cannot drift into a lie.
 *
 * ⚠️ IT IS STILL THE COMMON CASE. The agent only stores a schedule when it was
 * given a usable future date (see `normalizeProposalSchedule`), so "the creator
 * did not name a day" and "the model named yesterday, or today, and was
 * refused" both land here. Do not delete it as legacy.
 */
const PLANNED_TIMING = `Spread out from about an hour from now, ${DEFAULT_BATCH_INTERVAL_HOURS} hours apart`;

/**
 * `"2026-08-18"` → `"Aug 18"`.
 *
 * ⚠️ PINNED TO UTC ON PURPOSE, WHICH IS NOT THE SAME AS READING IT AS UTC. The
 * string is ALREADY an `America/New_York` calendar date (the store resolved it
 * there); all this does is print those three numbers. Letting the browser's own
 * zone in — `new Date("2026-08-18").toLocaleDateString()` with no `timeZone` —
 * is how a creator west of ET reads back "Aug 17" for a row that lands on the
 * 18th, which is the whole bug class this feature had to avoid.
 */
export function scheduleStartLabel(startDate: string): string {
  const d = new Date(`${startDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return startDate;
  return d.toLocaleDateString(undefined, {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
  });
}

/**
 * The Timing row's value: the real schedule when there is one, the honest
 * description of the fallback when there is not.
 *
 * ⛳ IT NAMES THE DAY AND THE RATE, AND NOT THE HOUR. Both halves are read
 * straight off the stored blob, and the door computes its instants from that
 * same blob, so the day and the rate are guaranteed. The times WITHIN a day are
 * the door's own (09:00–21:00 ET); printing them here would mean a second copy
 * of that window living in a file that cannot import it, and a promise nothing
 * pins. Say only what is proven.
 *
 * ⚠️ EVERY NUMBER IS CONCATENATED IN JS, never interpolated beside JSX text.
 * SWC drops the leading space of a text node that follows an expression and
 * wraps to a new line, so `{n} per day` ships as "3per day" while passing every
 * test. See `shortDate` for the same note.
 */
export function plannedTiming(
  schedule: AskProposalSchedule | null | undefined,
): string {
  if (!schedule) return PLANNED_TIMING;
  const start = scheduleStartLabel(schedule.startDate);
  return schedule.perDay === 1
    ? `Starts ${start}, one a day`
    : `Starts ${start}, ${schedule.perDay} a day`;
}

/**
 * Which campaign the rows land in. A campaign the panel cannot name is reported
 * as exactly that: the creator learns a campaign IS involved, and the card does
 * not invent which one.
 */
export function campaignLabel(
  campaignId: string | null,
  names: Readonly<Record<string, string>> | undefined,
): string {
  if (!campaignId) return "Not tied to a campaign";
  return names?.[campaignId] ?? "One of your campaigns";
}

/**
 * The Stage row's value — the planner section these rows land in.
 *
 * Sentence case, matching the planner's own phase pills, so the creator reads
 * the same word here that they will see on the row afterwards.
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
 * the creator already posted themselves — and that is permanent. A creator who
 * pressed confirm without reading this would find rows they cannot schedule.
 *
 * Returned as a whole string, and rendered only for POSTED: a warning shown
 * beside every stage is a warning nobody reads by the third time.
 */
export function phaseConsequence(phase: CreativePhase | null | undefined): string | null {
  if (phase !== "POSTED") return null;
  return "These go in as already posted, so Ripple will not post them for you. That cannot be undone on these rows.";
}

/** Reads `{ error }` off a refusal without letting a junk body throw. */
async function errorText(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body?.error === "string" && body.error.trim()) return body.error;
  } catch {
    /* fall through to the caller's fallback */
  }
  return fallback;
}

// ─── The card ───────────────────────────────────────────────────────────────

export interface AskProposalCardProps {
  /** The opaque id the agent handed back. The card fetches everything else. */
  proposalId: string;
  /**
   * `campaignId -> display name`, built by the panel from the `/api/campaigns`
   * list it already fetched for the suggestion chips. A MAP rather than a
   * resolved name because the panel does not learn which campaign until this
   * card's own fetch answers. A miss is said plainly rather than guessed at.
   */
  campaignNames?: Readonly<Record<string, string>>;
}

export function AskProposalCard({
  proposalId,
  campaignNames,
}: AskProposalCardProps) {
  const [state, setState] = useState<CardState>({ kind: "loading" });
  /** Refs the creator un-ticked. Subtraction only. */
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());

  // THE LOCK. See the module doc: state is async, a ref is not.
  const submittingRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/inspiration/ask/proposal/${encodeURIComponent(proposalId)}`,
        );
        if (cancelled) return;
        if (res.status === 410) {
          setState({
            kind: "expired",
            message: await errorText(res, "That suggestion has expired."),
          });
          return;
        }
        if (!res.ok) {
          setState({
            kind: "failed",
            message: await errorText(res, "Could not load this suggestion."),
            transient: res.status === 429,
          });
          return;
        }
        const data = (await res.json()) as ProposalReadWire;
        if (cancelled) return;
        if (data.status === "applying") {
          // No list to freeze: another tab holds the claim, so this tab never
          // saw the rows. Say what is happening rather than showing a blank.
          setState({
            kind: "applying",
            campaignId: null,
            schedule: null,
            phase: null,
            items: [],
            kept: 0,
            note: "These are being added right now. Reload in a moment to see the result.",
          });
        } else if (data.status === "applied") {
          setState({
            kind: "applied",
            added: data.createdPostIds?.length ?? 0,
            replay: true,
          });
        } else {
          setState({
            kind: "pending",
            campaignId: data.campaignId,
            schedule: data.schedule ?? null,
            phase: data.phase ?? null,
            items: data.items ?? [],
          });
        }
      } catch {
        if (!cancelled) {
          setState({
            kind: "failed",
            message: "Could not reach the server to load this suggestion.",
            transient: true,
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [proposalId]);

  const items = state.kind === "pending" ? state.items : [];
  const keep = items.filter((i) => !excluded.has(i.ref));

  const confirm = useCallback(async () => {
    // ⛔ SYNCHRONOUS, AND FIRST. A second click in the same frame returns here.
    if (submittingRef.current) return;
    if (state.kind !== "pending") return;
    const kept = state.items.filter((i) => !excluded.has(i.ref));
    if (kept.length === 0) return;
    submittingRef.current = true;

    const frozen = state.items;
    const frozenCampaignId = state.campaignId;
    const frozenSchedule = state.schedule;
    const frozenPhase = state.phase;
    setState({
      kind: "applying",
      campaignId: frozenCampaignId,
      schedule: frozenSchedule,
      phase: frozenPhase,
      items: frozen,
      kept: kept.length,
      note: null,
    });

    try {
      const res = await fetch("/api/posts/batch-plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          proposalId,
          ...(excluded.size > 0 ? { exclude: [...excluded] } : {}),
        }),
      });

      if (res.status === 410) {
        setState({
          kind: "expired",
          message: await errorText(res, "That suggestion has expired."),
        });
        return;
      }
      if (res.status === 409) {
        // Another press is mid-write. Not a failure and not retryable by us:
        // that write will finish and record the summary a reload replays.
        setState({
          kind: "applying",
          campaignId: frozenCampaignId,
          schedule: frozenSchedule,
          phase: frozenPhase,
          items: frozen,
          kept: kept.length,
          note: await errorText(res, "These are still being added."),
        });
        return;
      }
      if (!res.ok) {
        setState({
          kind: "failed",
          message: await errorText(res, "Could not add these to your planner."),
          // 429 is the one refusal that is TRUE NOW and FALSE LATER, so it is
          // the one that earns a button. Every other refusal here is a rule.
          transient: res.status === 429,
        });
        return;
      }

      const body = (await res.json()) as ConfirmWire;
      const added = body.createdPostIds?.length ?? 0;
      // No `outcomes` means the recorded summary was REPLAYED: this press
      // planned nothing, so it must never read as a fresh success.
      if (!body.outcomes) {
        setState({ kind: "applied", added, replay: true });
        return;
      }
      const failures: NamedFailure[] = body.outcomes
        .filter((o) => o.status === "failed")
        .map((o) => ({
          ref: o.ref,
          handle: frozen.find((i) => i.ref === o.ref)?.handle ?? null,
          message: o.message ?? "This one could not be added.",
        }));
      setState(
        failures.length > 0
          ? { kind: "partial", added, failures }
          : { kind: "applied", added, replay: false },
      );
    } catch {
      setState({
        kind: "failed",
        message: "Could not reach the server. Nothing was added.",
        transient: true,
      });
    } finally {
      submittingRef.current = false;
    }
  }, [state, excluded, proposalId]);

  const toggle = useCallback((ref: string) => {
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(ref)) next.delete(ref);
      else next.add(ref);
      return next;
    });
  }, []);

  // ─── Terminal renders ─────────────────────────────────────────────────────

  if (state.kind === "loading") {
    return (
      <Shell tone="neutral">
        <div className="flex items-center gap-2">
          <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
          <span className="text-sm text-themed-muted">Loading the suggestion…</span>
        </div>
      </Shell>
    );
  }

  if (state.kind === "expired") {
    // Grey, not red. Nothing went wrong; the door simply closed.
    return (
      <Shell tone="muted" data-testid="ask-proposal-expired">
        <Heading icon={<Clock className="h-3.5 w-3.5" aria-hidden />} tone="muted">
          Suggestion expired
        </Heading>
        <p className="mt-1.5 text-sm leading-relaxed text-themed-muted">
          {state.message}
        </p>
      </Shell>
    );
  }

  if (state.kind === "failed") {
    return (
      <Shell tone="danger" data-testid="ask-proposal-failed">
        <Heading
          icon={<AlertTriangle className="h-3.5 w-3.5" aria-hidden />}
          tone="danger"
        >
          Nothing was added
        </Heading>
        {/* The server's sentence, verbatim. Never re-worded, never summarised. */}
        <p className="mt-1.5 text-sm leading-relaxed text-themed">{state.message}</p>
        {canRetry(state) ? (
          <button
            type="button"
            data-testid="ask-proposal-retry"
            onClick={() => setState({ kind: "loading" })}
            className="mt-2.5 inline-flex items-center rounded-md border border-themed px-2.5 py-1 text-control font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
          >
            Try again
          </button>
        ) : (
          <p className="mt-1.5 text-xs leading-relaxed text-themed-muted">
            Ask again to get a fresh suggestion you can confirm.
          </p>
        )}
      </Shell>
    );
  }

  if (state.kind === "applied") {
    return (
      <Shell tone="success" data-testid="ask-proposal-applied">
        <Heading icon={<Check className="h-3.5 w-3.5" aria-hidden />} tone="success">
          {/* THE LIE THIS CARD MUST NEVER TELL is a replay rendered as a fresh
              success. Two headings, one boolean, and it is the boolean the read
              door exists to supply. */}
          {state.replay ? "Already added" : "Added to your planner"}
        </Heading>
        <p className="mt-1.5 text-sm leading-relaxed text-themed">
          {state.replay
            ? `${state.added} ${rowWord(state.added)} from this suggestion are already in your planner. Nothing was added again.`
            : `${state.added} ${rowWord(state.added)} added.`}
        </p>
        <PlannerLink />
      </Shell>
    );
  }

  if (state.kind === "partial") {
    return (
      <Shell tone="warning" data-testid="ask-proposal-partial">
        <Heading
          icon={<AlertTriangle className="h-3.5 w-3.5" aria-hidden />}
          tone="warning"
        >
          Some rows did not land
        </Heading>
        <p className="mt-1.5 text-sm leading-relaxed text-themed">
          {`${state.added} added, ${state.failures.length} failed.`}
        </p>
        <ul className="mt-2 space-y-1.5">
          {state.failures.map((f) => (
            <li key={f.ref} className="text-xs leading-relaxed text-themed-muted">
              <span className="font-medium text-themed">
                {f.handle ? `@${f.handle}` : "One video"}
              </span>
              <span className="block">{f.message}</span>
            </li>
          ))}
        </ul>
        {/* ⛔ NO RETRY BUTTON. See the module doc: this proposal is spent the
            instant the rows committed, so a second press here is answered from
            the recorded summary and plans nothing. The recovery the server
            itself names is a fresh proposal. */}
        <p className="mt-2 text-xs leading-relaxed text-themed-muted">
          {`Ask again to plan the ${state.failures.length} that failed. Confirming this suggestion a second time would add nothing.`}
        </p>
        <PlannerLink />
      </Shell>
    );
  }

  // ─── applying / pending — the two states that show the list ───────────────

  const applying = state.kind === "applying";
  const listed = applying ? state.items : items;
  const emptied = !applying && keep.length === 0;

  return (
    <Shell tone="proposal" data-testid="ask-proposal-card">
      <Heading icon={<ListPlus className="h-3.5 w-3.5" aria-hidden />} tone="proposal">
        Add these to your planner
      </Heading>

      {/* THE BLAST RADIUS. Count, campaign, dates, scripts, timing, price —
          above the button, always, and never behind a disclosure.

          A two-column GRID, not a stack of flex rows: at 390px the timing value
          wraps, and with flex rows the continuation line hung under the LABEL
          instead of under its own value. A fixed label column keeps every value
          on one left edge and every wrap aligned under it. */}
      <dl className="mt-2 grid grid-cols-[5.5rem_1fr] gap-x-2 gap-y-1 text-xs leading-relaxed text-themed-muted">
        <dt className="text-themed-dim">Rows</dt>
        <dd className="font-medium text-themed" data-testid="ask-proposal-count">
          {applying
            ? `${state.kept} of ${listed.length} ${rowWord(listed.length)}`
            : `${keep.length} of ${listed.length} ${rowWord(listed.length)}`}
        </dd>
        <dt className="text-themed-dim">Campaign</dt>
        <dd className="font-medium text-themed">
          {campaignLabel(state.campaignId, campaignNames)}
        </dd>
        {/* ⚠️ THESE ARE THE VIDEOS' OWN POST DATES, NOT A SCHEDULE, and the
            label still says so. The schedule now has its own row below; these
            two must never be confused, which is why neither label is just
            "Dates". This one is when the source videos were POSTED. */}
        <dt className="text-themed-dim">Video dates</dt>
        <dd className="font-medium text-themed">{proposalDateRange(listed)}</dd>
        <dt className="text-themed-dim">Scripts</dt>
        <dd className="font-medium text-themed" data-testid="ask-proposal-scripts">
          {scriptTally(listed)}
        </dd>
        <dt className="text-themed-dim">Timing</dt>
        {/* What the confirm door ACTUALLY does — the stored schedule when the
            agent set one, and otherwise the same fallback constant the door
            schedules with. Not a promise this card makes; a description of what
            the button on it will produce, built from the same blob the door
            reads. See `plannedTiming`. */}
        <dd className="font-medium text-themed" data-testid="ask-proposal-timing">
          {plannedTiming(
            state.kind === "pending" || state.kind === "applying"
              ? state.schedule
              : null,
          )}
        </dd>
        {/* WHICH PLANNER SECTION THESE LAND IN. Shown for every stage, not just
            the interesting ones: a row that appears in a section the creator did
            not expect is a row they go looking for. `POSTED` additionally gets
            the consequence sentence below, because it is the only stage that
            also decides whether Ripple may ever publish the row. */}
        <dt className="text-themed-dim">Stage</dt>
        <dd className="font-medium text-themed" data-testid="ask-proposal-phase">
          {phaseLabel(
            state.kind === "pending" || state.kind === "applying" ? state.phase : null,
          )}
        </dd>
        <dt className="text-themed-dim">Cost</dt>
        {/* Stated, never implied. Silence here reads as "unknown", and an
            unknown price is worse than a zero. */}
        <dd className="font-medium text-themed" data-testid="ask-proposal-credits">
          0 credits now
        </dd>
      </dl>
      <p className="mt-1 text-xs leading-relaxed text-themed-dim">
        Credits are charged later, when you schedule a row.
      </p>

      {/* ⛔ THE POSTED CONSEQUENCE — ABOVE THE BUTTON, NEVER BEHIND A TOGGLE.
          The only irreversible thing this card can do, so it gets the one piece
          of colour on the panel and a `role="note"` rather than a quiet grey
          line under the price.

          ⚠️ `color-mix`, NOT `bg-[var(--color-warning)]/8`. Tailwind 3.4
          compiles the slash form against a CSS variable to ZERO CSS, silently —
          the same trap `Shell`'s tone map below documents. */}
      {phaseConsequence(
        state.kind === "pending" || state.kind === "applying" ? state.phase : null,
      ) && (
        <p
          role="note"
          data-testid="ask-proposal-phase-consequence"
          className="mt-2 rounded-md border border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_7%,transparent)] px-2.5 py-1.5 text-xs leading-relaxed text-themed"
        >
          {phaseConsequence(
            state.kind === "pending" || state.kind === "applying" ? state.phase : null,
          )}
        </p>
      )}

      {/* THE ROWS. Un-tick to leave one out. There is no way to add one.
          Dimmed while a confirm is in flight, so "frozen" is visible and not
          just enforced — the disabled boxes alone read as a rendering glitch. */}
      <ul
        className={`mt-2.5 divide-y divide-[color-mix(in_srgb,var(--foreground)_10%,transparent)] border-y border-themed${
          applying ? " opacity-60" : ""
        }`}
      >
        {listed.map((item) => {
          const off = excluded.has(item.ref);
          return (
            <li key={item.ref} className={off ? "opacity-50" : undefined}>
              <label className="flex cursor-pointer items-center gap-2.5 py-2">
                <input
                  type="checkbox"
                  checked={!off}
                  disabled={applying}
                  onChange={() => toggle(item.ref)}
                  aria-label={
                    item.handle ? `Include @${item.handle}` : "Include this video"
                  }
                  className="h-3.5 w-3.5 shrink-0 accent-[var(--color-primary)]"
                />
                {/* A row with no stored thumbnail gets an empty SLOT, never an
                    <img src="">: an empty src makes the browser re-request the
                    whole page, which the harness console caught. The slot is
                    kept so the four rows stay aligned. */}
                {item.thumbnailUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={item.thumbnailUrl}
                    alt=""
                    aria-hidden
                    className="h-11 w-8 shrink-0 rounded-md object-cover surface-secondary"
                  />
                ) : (
                  <span
                    aria-hidden
                    className="h-11 w-8 shrink-0 rounded-md surface-secondary"
                  />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-medium text-themed">
                    {item.handle ? `@${item.handle}` : "Unknown creator"}
                  </span>
                  <span className="block text-[11px] text-themed-dim">
                    {shortDate(item.postedAt) ?? "No date"}
                  </span>
                </span>
                <span
                  className={
                    item.hasScript
                      ? "shrink-0 font-mono text-micro uppercase text-[var(--color-success)]"
                      : "shrink-0 font-mono text-micro uppercase text-themed-dim"
                  }
                >
                  {item.hasScript ? "Script found" : "No script"}
                </span>
              </label>
            </li>
          );
        })}
      </ul>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="ask-proposal-confirm"
          onClick={() => void confirm()}
          disabled={applying || emptied}
          className={
            applying || emptied
              ? "inline-flex cursor-not-allowed items-center gap-2 rounded-lg border border-themed px-3 py-1.5 text-sm font-medium text-themed-muted opacity-70"
              : "inline-flex items-center gap-2 rounded-lg bg-[var(--color-primary)] px-3 py-1.5 text-sm font-medium text-[var(--color-primary-foreground)] transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
          }
        >
          {applying ? (
            <>
              <RippleLoader
                variant="inline"
                hideLabel
                color="current"
                label="Adding"
                size={14}
              />
              Adding…
            </>
          ) : (
            `Add ${keep.length} ${rowWord(keep.length)}`
          )}
        </button>
        {emptied && (
          <span className="text-xs text-themed-muted">
            Pick at least one video to add.
          </span>
        )}
        {applying && state.note && (
          <span className="text-xs text-themed-muted" role="status">
            {state.note}
          </span>
        )}
      </div>
    </Shell>
  );
}

/**
 * The ONE case a retry is real: a refusal that is true now and false in a
 * minute (429, or a network drop), where NOTHING was written. Every other
 * refusal this card can reach is either a rule (400) or a spent proposal, and
 * offering a press against those is offering a guaranteed no-op.
 */
function canRetry(state: Extract<CardState, { kind: "failed" }>): boolean {
  return state.transient;
}

// ─── Chrome ─────────────────────────────────────────────────────────────────

type Tone = "proposal" | "success" | "warning" | "danger" | "muted" | "neutral";

/**
 * Each state gets its OWN border and wash, so the six are distinguishable at a
 * glance and in greyscale (the icon and the heading word change too, never the
 * hue alone). `color-mix` throughout: Tailwind 3.4 compiles `bg-[var(--x)]/NN`
 * to nothing at all, silently.
 */
const TONE_SHELL: Record<Tone, string> = {
  proposal:
    "border-[color-mix(in_srgb,var(--color-primary)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_5%,transparent)]",
  success:
    "border-[color-mix(in_srgb,var(--color-success)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-success)_6%,transparent)]",
  warning:
    "border-[color-mix(in_srgb,var(--color-warning)_40%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_7%,transparent)]",
  danger:
    "border-[color-mix(in_srgb,var(--color-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_6%,transparent)]",
  muted: "border-themed bg-[color-mix(in_srgb,var(--foreground)_4%,transparent)]",
  neutral: "border-themed",
};

const TONE_TEXT: Record<Tone, string> = {
  proposal: "text-[var(--color-primary)]",
  success: "text-[var(--color-success)]",
  warning: "text-[var(--color-warning)]",
  danger: "text-[var(--color-danger)]",
  muted: "text-themed-dim",
  neutral: "text-themed-muted",
};

function Shell({
  tone,
  children,
  ...rest
}: {
  tone: Tone;
  children: React.ReactNode;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    // `min-w-0 w-full`: the card is dropped inside a FLEX item in both panels
    // and inside a GRID item in the review harness, and both give their
    // children an automatic minimum size. Without this, the row's `truncate`
    // handle (which is `white-space: nowrap`) propagates its full width up the
    // tree and the whole page grows past a 390px viewport — a real, captured
    // regression, invisible at 1440.
    <div
      {...rest}
      className={`w-full min-w-0 rounded-2xl rounded-bl-sm border px-4 py-3 ${TONE_SHELL[tone]}`}
    >
      {children}
    </div>
  );
}

function Heading({
  icon,
  tone,
  children,
}: {
  icon: React.ReactNode;
  tone: Tone;
  children: React.ReactNode;
}) {
  return (
    <p
      className={`flex items-center gap-1.5 font-mono text-micro uppercase ${TONE_TEXT[tone]}`}
    >
      {icon}
      {children}
    </p>
  );
}

/** The planner is where the rows now are, so the card says how to get there. */
function PlannerLink() {
  return (
    <Link
      href="/posts"
      className="mt-2 inline-flex items-center text-xs font-medium text-[var(--color-primary)] underline underline-offset-2"
    >
      Open the planner
    </Link>
  );
}
