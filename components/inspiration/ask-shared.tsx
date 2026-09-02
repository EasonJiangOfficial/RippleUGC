"use client";

/**
 * Shared leaf for the Ask research console: the answer renderer, the chat/
 * history shapes, and the suggestion chips.
 *
 * WHY THIS FILE EXISTS — it breaks a value-level import cycle, not a style
 * preference. `AskPanel` renders `AskPanelFullPage` (the expanded takeover),
 * and `AskPanelFullPage` imported `AnswerWithCitations` / `SUGGESTIONS`
 * (the old fixed suggestion list, since replaced by `buildAskSuggestions`
 * below) / `relativeTime` — VALUES, not just types — back from `AskPanel`.
 * That mutual `import` makes the two modules a strongly-connected component
 * in the bundle graph, so whichever the bundler evaluates second reads a
 * `const` binding from a partner that has not finished evaluating: a
 * temporal dead zone, observed in production as `ReferenceError: Cannot
 * access '<minified>' before initialization` (client/runtime
 * CLIENT_UNHANDLED_REJECTION). Both partners now import this leaf, which
 * imports neither of them — `buildAskSuggestions` stays a PURE function here
 * for the same reason; the fetching that feeds it lives only in `AskPanel`.
 *
 * `components/inspiration/__tests__/no-import-cycles.test.ts` fails the build
 * if a cycle is reintroduced.
 */
import {
  useState,
  useRef,
  useEffect,
  useCallback,
  Fragment,
  Children,
  isValidElement,
  cloneElement,
} from "react";
import type { ReactNode } from "react";
import {
  Copy,
  Check,
  ArrowUpRight,
  AlertTriangle,
  Search,
  CalendarPlus,
} from "lucide-react";
import { MeaningIcon } from "@/components/ui/MeaningIcon";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import { CitationCard } from "./CitationCard";
import type { AskCitation } from "@/lib/inspiration/ask";
import { useUnmountSafeTimeout } from "@/lib/hooks/useUnmountSafeTimeout";

// Exported so AskPanelFullPage (the ChatGPT/Claude-style takeover rendered
// when the console expands) can share these shapes and constants verbatim
// instead of redeclaring or forking them.
export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
  citations?: AskCitation[];
  /**
   * The worker terminally FAILED this ask (row `status: "failed"`, carrying
   * the canned apology string). Rendered through `AskFailureNotice` — never
   * through `AnswerWithCitations`, which styled a failure exactly like a real
   * grounded answer AND hung a full Sources rail under it, implying the agent
   * had researched those sources and concluded nothing.
   */
  failed?: boolean;
  /**
   * This answer came from the FAST help path (POST /api/help/chat), not from
   * corpus research. Set so the panel can offer a one-click escalation under
   * it: routing is a guess, and the documented tie-break is to guess FAST (see
   * lib/agent/ripple-agent-route.ts), which is only honest if the expensive
   * path is one click away when the guess was wrong.
   */
  helpRouted?: boolean;
  /** The user question that produced a `helpRouted` answer, for escalation. */
  sourceQuestion?: string;
  /**
   * The agent offered to add planner rows, and this is the server-held
   * proposal's opaque id — stripped out of the answer text by
   * `extractAskProposalMarker` (lib/inspiration/ask-intent.ts) at the moment
   * the answer is read.
   *
   * ⚠️ AN ID, NEVER THE LIST. `AskProposalCard` fetches everything it renders
   * from the read door; a turn that carried the rows would be a client that
   * could change the rows.
   */
  proposalId?: string;
}

/** A single past ask as returned by GET /api/inspiration/ask. */
export interface HistoryItem {
  id: string;
  question: string;
  answer: string | null;
  status: "pending" | "done" | "failed";
  createdAt: string;
}

/**
 * Contextual Ask suggestion chips — campaign-level, niche-level, and
 * general, mixed together so a creator sees personalized starters alongside
 * the always-on general ones (owner: "replace these options it should
 * reflect the creator's campaigns they're in ... along with general ones").
 *
 * `buildAskSuggestions` is a PURE function (no React, no fetching) so it can
 * be unit-tested directly and so `AskPanel` (the only fetcher — see its
 * module doc) can compute the same list once and hand it to both the inline
 * console and `AskPanelFullPage` as a prop, per this file's whole reason for
 * existing (no cross-panel imports).
 *
 * Cap and ordering rule (pinned in
 * `components/inspiration/__tests__/ask-shared.test.ts` — change both
 * together):
 *  - `ASK_SUGGESTIONS_CAP` = 5 total chips.
 *  - The two `GENERAL_ASK_SUGGESTIONS` are always the last two slots,
 *    reserved up front, so the row never loses its general fallback to a
 *    creator with many campaigns/niches.
 *  - The remaining (cap - general.length) = 3 slots are filled by a
 *    round-robin interleave of campaign chips and niche chips (campaign
 *    first each round: campaign[0], niche[0], campaign[1], niche[1], ...),
 *    so a creator with several campaigns AND niches sees a MIX, not one
 *    tier crowding the other out.
 *  - Each campaign/niche contributes exactly ONE chip (never two) — the
 *    phrasing alternates by that entity's own index within its tier
 *    ("most popular vids" for even indexes, "best hooks" for odd), which is
 *    what keeps a creator with e.g. 12 campaigns from seeing 5 chips all
 *    naming the same campaign.
 *  - A campaign/niche whose name is blank or whitespace-only is dropped
 *    before indexing (so it never shifts another entity's phrasing or
 *    produces "...for right now?").
 *  - The name goes in WHOLE, however long. It used to be clamped to 40 chars
 *    with a trailing "…" *inside the sentence*, and `AskPanel` submitted that
 *    sentence verbatim — so clicking the chip literally asked the research
 *    agent about `"Summer Skincare Refresh — Extremely Lon… right now?"`, and
 *    campaign scoping silently broke with it, because `matchAskCampaign`
 *    token-matches the question against real campaign names and a mangled
 *    name matches nothing. Long names are now clamped for DISPLAY ONLY, in
 *    CSS, by `AskSuggestionChip` — the submitted string is always the full
 *    question.
 *  - Zero campaigns AND zero niches (including: still loading, or the fetch
 *    failed) → the interleave is empty, so the function returns exactly
 *    `GENERAL_ASK_SUGGESTIONS` — never an empty row, never a spinner.
 */
export interface AskSuggestionEntity {
  name: string;
}

/** Always-available chips — shown whenever there's room, last two slots. */
export const GENERAL_ASK_SUGGESTIONS = [
  "What are the trending formats this week?",
  "What are the trending hooks right now?",
];

export const ASK_SUGGESTIONS_CAP = 5;

function trimmedNames(entities: readonly AskSuggestionEntity[]): string[] {
  return entities.map((e) => e.name.trim()).filter((name) => name.length > 0);
}

/** One chip per name, alternating phrasing by index within this tier. */
function tierChips(names: readonly string[]): string[] {
  return names.map((name, i) =>
    i % 2 === 0
      ? `What are the most popular vids for ${name} right now?`
      : `What are the best hooks for ${name} right now?`,
  );
}

export function buildAskSuggestions({
  campaigns = [],
  niches = [],
}: {
  campaigns?: readonly AskSuggestionEntity[];
  niches?: readonly AskSuggestionEntity[];
}): string[] {
  const campaignChips = tierChips(trimmedNames(campaigns));
  const nicheChips = tierChips(trimmedNames(niches));

  // Round-robin interleave: campaign[0], niche[0], campaign[1], niche[1], ...
  const interleaved: string[] = [];
  const rounds = Math.max(campaignChips.length, nicheChips.length);
  for (let i = 0; i < rounds; i++) {
    if (campaignChips[i]) interleaved.push(campaignChips[i]);
    if (nicheChips[i]) interleaved.push(nicheChips[i]);
  }

  if (interleaved.length === 0) {
    return GENERAL_ASK_SUGGESTIONS;
  }

  const personalSlots = ASK_SUGGESTIONS_CAP - GENERAL_ASK_SUGGESTIONS.length;
  return [
    ...interleaved.slice(0, Math.max(personalSlots, 0)),
    ...GENERAL_ASK_SUGGESTIONS,
  ].slice(0, ASK_SUGGESTIONS_CAP);
}

/**
 * ═══ ACTION SUGGESTIONS — the pills that show the agent can WRITE ═══════════
 *
 * Every chip above is a QUESTION. The agent has been able to put rows in the
 * creator's planner since #1431 (add + attach) and to take them out again
 * since #1434 (remove + detach), and NONE of that was visible anywhere a
 * creator looks. Owner: *"add pills for the agent actually writing to the post
 * planner ... add seven videos to Phrasly that are from top trending videos
 * for the study niche this week ... so creators kind of know how to use this
 * agent"*.
 *
 * ⛳ THESE ARE DISCOVERY, NOT SYNTAX. The creator may type any wording; a pill
 * is one worked example they can edit. Nothing here is a command grammar, and
 * no pill exists to paper over a routing gap.
 *
 * ═══ WHAT MAY BE PROMISED, AND WHAT MAY NOT ════════════════════════════════
 * The agent has exactly TWO write-shaped tools, and this list is bounded by
 * their real arguments:
 *
 *   `propose_planner_rows`  (worker/inspiration-ask.ts) — add new rows, each
 *      with a retrieved or pasted video attached as its reference. Takes a
 *      campaign name and a per-day count, so QUANTITY and CAMPAIGN are real.
 *      Niche and time window are real too: they steer RETRIEVAL before the
 *      prompt is built.
 *   `unplan_planner_rows`   — remove whole rows, or take the reference off a
 *      row and keep the row.
 *
 * ⛔ THERE IS NO "ATTACH A REFERENCE TO A ROW I ALREADY HAVE" TOOL. Attaching
 * only ever happens as part of ADDING. A pill offering to attach a video to an
 * existing row would be a pill that always fails, so it is not written. The
 * attach verb is surfaced inside the add sentence instead, which is the only
 * place it is true.
 *
 * ⛔ NO PILL PROMISES A START DAY. Rows are scheduled from about an hour after
 * the creator confirms, and the tool description tells the model not to promise
 * otherwise.
 *
 * ═══ EVERY SENTENCE MUST ROUTE TO RESEARCH ═════════════════════════════════
 * `classifyRippleAgentRoute` (lib/agent/ripple-agent-route.ts) sends anything
 * without a positive research signal to the fast HELP path, which has NO TOOLS
 * and would answer "add seven videos" with a description of how to add seven
 * videos by hand. That is the exact failure this feature exists to close, so
 * each sentence below carries a corpus noun ("trending", "viral", "videos") on
 * purpose, and `__tests__/ask-action-suggestions.test.ts` asserts it.
 *
 * ═══ REAL DATA, OR NO NAME AT ALL ══════════════════════════════════════════
 * The campaign and niche come from the SAME two fetches that feed the question
 * chips (`AskPanel`: GET /api/campaigns, GET /api/inspiration/niches). A pill
 * naming a campaign the creator does not have is worse than a pill naming
 * none, so when the fetch is empty or still in flight each sentence falls back
 * to wording that is true for everybody ("my planner", "my niche") rather than
 * to an invented name.
 */
export type AskSuggestionKind = "ask" | "do";

export interface AskSuggestion {
  readonly text: string;
  /** `"do"` writes to the planner (behind a confirm card); `"ask"` reads. */
  readonly kind: AskSuggestionKind;
}

/** How many rows the add pill asks for. The owner's own example number. */
const ACTION_ROW_COUNT = 7;

export function buildAskActionSuggestions({
  campaigns = [],
  niches = [],
}: {
  campaigns?: readonly AskSuggestionEntity[];
  niches?: readonly AskSuggestionEntity[];
}): AskSuggestion[] {
  const campaign = trimmedNames(campaigns)[0] ?? null;
  const niche = trimmedNames(niches)[0] ?? null;

  const target = campaign ?? "my planner";
  const nicheClause = niche ? `${niche} ` : "";
  const rowsOf = campaign ? `${campaign} planner rows` : "planner rows";

  return [
    // ADD — the owner's worked example: quantity, campaign, niche, window.
    {
      kind: "do",
      text: `Add ${ACTION_ROW_COUNT} videos to ${target} from the top trending ${nicheClause}videos this week`,
    },
    // ADD + ATTACH — the only true way to say "attach a reference".
    {
      kind: "do",
      text: `Plan a week of rows from the videos going viral in ${
        niche ?? "my niche"
      }, each with its reference attached`,
    },
    // DETACH — keep the row, drop the reference.
    {
      kind: "do",
      text: `Take the reference videos off my upcoming ${rowsOf}`,
    },
    // REMOVE — whole rows, and only the ones nothing was filmed for.
    {
      kind: "do",
      text: "Clear my empty planner rows that still have no videos on them",
    },
  ];
}

/** Format a date as a compact relative string (e.g. "3 min ago", "2 days ago"). */
export function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

/**
 * A suggestion chip. The chip SUBMITS `question` verbatim — the full,
 * unmangled sentence — and clamps only what's painted, via `truncate`, with
 * the whole question in `title` for hover. See `buildAskSuggestions`' doc for
 * the bug this replaced (the clamped display string was being submitted as
 * the real question, breaking campaign scoping).
 */
export function AskSuggestionChip({
  question,
  onSelect,
}: {
  question: string;
  onSelect: (question: string) => void;
}) {
  return (
    <button
      type="button"
      title={question}
      onClick={() => onSelect(question)}
      data-ask-suggestion=""
      data-ask-suggestion-kind="ask"
      className="group inline-flex max-w-full items-center gap-1.5 rounded-full border border-themed px-3 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
    >
      <span data-ask-suggestion-text="" className="min-w-0 truncate">
        {question}
      </span>
      <ArrowUpRight className="h-3 w-3 shrink-0 text-themed-dim transition-colors group-hover:text-[var(--color-primary)]" />
    </button>
  );
}

/**
 * An ACTION chip — a pill that puts rows in, or takes rows out of, the
 * creator's planner.
 *
 * ⛳ IT MUST NOT LOOK LIKE THE QUESTION PILLS, AND THE DIFFERENCE MUST SURVIVE
 * GREYSCALE. Three signals carry it, none of them colour alone:
 *   1. Shape — a rectangle at the button radius, next to full-radius pills.
 *   2. A coloured icon TILE, through `MeaningIcon`. The meaning is `schedule`
 *      because a planner row IS a queued post; the hue is never named here.
 *   3. The sentence is printed WHOLE, on two lines if it needs them, because
 *      a creator learning what the agent can do has to read the verb.
 *
 * Blue stays the ACTION accent and is not used here: the send button is the
 * one filled blue element in this view.
 *
 * ⚠️ The chip SUBMITS `sentence` verbatim, same rule as `AskSuggestionChip` —
 * campaign scoping matches the creator's real deal names against the question
 * text, so a display-clamped string must never be the thing that is sent.
 */
export function AskActionChip({
  sentence,
  onSelect,
}: {
  sentence: string;
  onSelect: (sentence: string) => void;
}) {
  return (
    <button
      type="button"
      title={sentence}
      onClick={() => onSelect(sentence)}
      data-ask-suggestion=""
      data-ask-suggestion-kind="do"
      className="group flex w-full items-center gap-2.5 rounded-lg border border-themed surface-secondary px-2.5 py-2 text-left transition-colors hover:bg-themed-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
    >
      <MeaningIcon
        meaning="schedule"
        icon={CalendarPlus}
        tile
        size={14}
        tileSize={26}
      />
      <span
        data-ask-suggestion-text=""
        className="min-w-0 flex-1 text-xs leading-snug text-themed-muted transition-colors group-hover:text-themed"
      >
        {sentence}
      </span>
    </button>
  );
}

/**
 * The starter block: ONE section, not two.
 *
 * ⛳ IT USED TO BE TWO HEADED SECTIONS and the owner asked why (*"combine
 * these options why is it 2 separate sections"*, 2026-09-01). It is now a
 * single heading over both kinds of starter. The kinds are still telling
 * apart — that was never the heading's job. `AskActionChip` and
 * `AskSuggestionChip` already differ by SHAPE and by an icon tile, and the
 * caption under the action grid names them out loud ("The cards above ...")
 * so the safety promise can never read forward onto the question pills.
 *
 * ⛳ IT LIVES IN THE EMPTY STATE, NOT ABOVE THE COMPOSER. That placement IS
 * the layout fix. The chips used to be crammed into a strip between a large
 * empty answer area and the composer, wrapping onto three ragged rows at
 * 1440 and five at 390 (owner: *"looks cramped ... the container is smaller
 * than it should be"*). The room they needed was already on the screen,
 * directly above them, doing nothing. Nothing was loosened to fix it: the
 * paddings, the type sizes and the pill geometry are unchanged, the block
 * simply moved into the space it was starved next to.
 *
 * ACTIONS COME FIRST because they are the capability nobody knew existed. The
 * questions were always discoverable; writing to the planner was not.
 */
export function AskStarters({
  actions,
  questions,
  onSelect,
}: {
  actions: readonly AskSuggestion[];
  questions: readonly string[];
  onSelect: (sentence: string) => void;
}) {
  return (
    <div className="w-full space-y-3">
      <p className="font-mono text-[10px] uppercase tracking-wider text-themed-dim">
        Ask the agent
      </p>

      {actions.length > 0 && (
        <div className="space-y-2">
          <div className="grid gap-2 sm:grid-cols-2">
            {actions.map((a) => (
              <AskActionChip key={a.text} sentence={a.text} onSelect={onSelect} />
            ))}
          </div>
          {/* Propose-then-confirm, said once, and pointed BACKWARDS at the
              cards. A creator has to know a card is safe to press before they
              will press one, and the question pills below write nothing, so
              the sentence must not read forward onto them. */}
          <p className="text-[11px] leading-relaxed text-themed-dim">
            The cards above write rows to your planner. The agent shows you the
            rows first. Nothing changes until you press Confirm.
          </p>
        </div>
      )}

      {questions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {questions.map((q) => (
            <AskSuggestionChip key={q} question={q} onSelect={onSelect} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * THE ESCALATION. Rendered under a `helpRouted` answer.
 *
 * Intent routing is a guess, and the tie-break is deliberately the FAST path
 * (lib/agent/ripple-agent-route.ts) because a wrong fast answer costs a second
 * while a wrong slow one costs minutes, money, and one of the hourly slots.
 * That trade is only honest if the expensive path is one click away when the
 * guess was wrong, which is this button. Hidden while a call is in flight, and
 * for a creator with no research entitlement, so it is never a dead end.
 */
export function AskEscalateButton({ onEscalate }: { onEscalate: () => void }) {
  return (
    <button
      type="button"
      onClick={onEscalate}
      data-testid="ask-escalate"
      className="inline-flex items-center gap-1.5 rounded-full border border-themed px-2.5 py-1 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
    >
      <Search className="h-3 w-3 shrink-0" aria-hidden />
      Research this in my niches instead
    </button>
  );
}

/** `m:ss` elapsed clock for the wait state (e.g. "0:07", "12:41"). */
export function formatAskElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Shown when the client stops watching an ask that is STILL RUNNING on the
 * worker. Deliberately not "please try again": a retry creates a new row, a
 * new job, and a second metered LLM call for an answer that has already been
 * paid for and is still on its way. See lib/inspiration/ask-budgets.ts.
 */
export const ASK_STILL_RUNNING_NOTICE =
  "This is taking longer than usual, so we've stopped watching for it here. The research agent is still working, and the answer will appear in History when it lands. No need to ask again.";

/**
 * The honest wait state. Replaces a single static line ("Searching the trend
 * index…") that was shown for the entire multi-minute wait and was also
 * FALSE: retrieval completes synchronously inside the POST, before the row is
 * even created, so by the time this renders the trend index has already been
 * searched. What's actually happening is the metered LLM call on the worker.
 *
 * Carries an elapsed clock and says the page can be left, because at these
 * runtimes (up to 18 min) leaving is the normal case, not the edge case.
 */
export function AskWaitingBubble({
  elapsedMs,
  linkOnly = false,
}: {
  elapsedMs: number;
  /**
   * The ask is LINK-ONLY: retrieval was skipped and the agent is reading the
   * pasted video, not researching the corpus (see
   * lib/agent/ripple-agent-route.ts#referencesSpecificVideos).
   *
   * The default copy is a LIE on that path in both halves — nothing is being
   * "researched", and it does not take several minutes; a cached transcript
   * comes back in seconds. Same reasoning that made this component replace
   * "Searching the trend index…": the wait state has to describe the work
   * actually happening.
   */
  linkOnly?: boolean;
}) {
  return (
    <div className="flex justify-start">
      <div className="w-full max-w-[95%] space-y-1.5 rounded-2xl rounded-bl-sm surface-secondary px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <RippleLoader
            variant="inline"
            hideLabel
            color="current"
            label={linkOnly ? "Reading" : "Researching"}
            size={16}
          />
          <span className="text-sm font-medium text-themed">
            {linkOnly ? "Reading the video you pasted…" : "Researching your question…"}
          </span>
          <span
            className="text-xs tabular-nums text-themed-dim"
            aria-label="Time elapsed"
          >
            {formatAskElapsed(elapsedMs)}
          </span>
        </div>
        <p className="text-xs leading-relaxed text-themed-muted">
          {linkOnly
            ? "Only the video you pasted is being read, so the trend corpus is not searched. A video we have not seen before has to be transcribed first, which takes a little longer."
            : "Deep research can take several minutes. You can leave this page; the answer is saved to History either way."}
        </p>
      </div>
    </div>
  );
}

/**
 * Terminal-failure treatment. Visually distinct from an answer, and with NO
 * Sources rail: the agent did not research those sources to this conclusion,
 * it never got a conclusion at all.
 */
export function AskFailureNotice({ text }: { text: string }) {
  return (
    <div className="rounded-2xl rounded-bl-sm border border-[color-mix(in_srgb,var(--color-danger)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-danger)_6%,transparent)] px-4 py-3">
      <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--color-danger)]">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
        Research failed
      </p>
      {text.trim().length > 0 && (
        <p className="mt-1.5 text-sm leading-relaxed text-themed">{text}</p>
      )}
      <p className="mt-1.5 text-xs leading-relaxed text-themed-muted">
        No answer was produced, so there are no sources to show. Asking again
        starts a fresh research run.
      </p>
    </div>
  );
}

/**
 * The horizontal Sources carousel. Extracted from `AnswerWithCitations` so
 * the panel can render it DURING the wait — the POST already returns the
 * citations the answer will cite (see app/api/inspiration/ask/route.ts), and
 * withholding them until the answer text arrived meant a multi-minute wait
 * with nothing to look at while the sources sat in memory.
 *
 * `overflow-x-auto` alone clipped the third card mid-card with no affordance
 * (macOS hides scrollbars), so a right-edge fade marks the overflow whenever
 * there are enough cards to have any.
 */
export function SourcesRail({
  citations,
  flashIndex = null,
}: {
  citations: AskCitation[];
  flashIndex?: number | null;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  // The fade is a scroll affordance, so it must track ACTUAL overflow — a
  // card-count heuristic paints a gradient band over empty space whenever the
  // rail happens to fit, and misses overflow at narrow widths.
  const [canScrollRight, setCanScrollRight] = useState(false);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const sync = () =>
      setCanScrollRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(sync) : null;
    observer?.observe(el);
    return () => {
      el.removeEventListener("scroll", sync);
      observer?.disconnect();
    };
  }, [citations]);

  if (citations.length === 0) return null;
  return (
    <div>
      <div className="mb-1.5 flex items-baseline gap-1.5">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-themed-dim">
          Sources
        </p>
        <span className="text-[10px] font-medium tabular-nums text-themed-dim">
          {citations.length}
        </span>
      </div>
      <div className="relative">
        {/* items-start: cards size to their own content instead of the flex
            row's default stretch, which used to force a short format/creator
            card to match a tall video-thumbnail card's height — leaving dead
            space below its content. */}
        <div
          ref={scrollerRef}
          className="flex items-start gap-2 overflow-x-auto pb-1"
        >
          {citations.map((c) => (
            <CitationCard
              key={`${c.kind}-${c.index}`}
              citation={c}
              flash={flashIndex === c.index}
            />
          ))}
        </div>
        {canScrollRight && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-[var(--background)] to-transparent"
          />
        )}
      </div>
    </div>
  );
}

/**
 * Renders the assistant answer as markdown (headings, bold/italic, lists,
 * code, tables, etc — react-markdown, no rehype-raw so raw HTML never passes
 * through) with inline [N] markers converted to clickable mini-anchors that
 * scroll the matching citation card into view, followed by a horizontal rail
 * of citation cards.
 *
 * Exported so AskPanelFullPage reuses this verbatim for the full-page thread
 * — the exact same answer + Sources carousel rendering, not a fork of it.
 */
export function AnswerWithCitations({
  text,
  citations,
}: {
  text: string;
  citations: AskCitation[];
}) {
  const [flashIndex, setFlashIndex] = useState<number | null>(null);
  const armTimeout = useUnmountSafeTimeout();

  // Map index → exists, used to decide which [N] markers are clickable.
  const indexSet = new Set(citations.map((c) => c.index));

  const scrollToCitation = useCallback((index: number) => {
    const el = document.getElementById(`cite-${index}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    setFlashIndex(index);
    // Clear the flash after the highlight animation completes.
    armTimeout(() => setFlashIndex(null), 900);
  }, [armTimeout]);

  return (
    <>
      <div className="askpanel-markdown rounded-2xl rounded-bl-sm surface-secondary px-4 py-2.5 text-sm text-themed">
        <ReactMarkdown
          remarkPlugins={[remarkGfm, remarkBreaks]}
          components={citationComponents(indexSet, scrollToCitation)}
        >
          {text}
        </ReactMarkdown>
      </div>
      <SourcesRail citations={citations} flashIndex={flashIndex} />
    </>
  );
}

/**
 * Split a plain-text string, replacing every `[N]` that maps to a known
 * citation with a clickable mini-anchor button. Unknown indexes pass through
 * as plain text so the agent can still write `[1] [2]` literals without
 * breaking anything.
 */
function splitCitations(
  text: string,
  indexSet: Set<number>,
  onClick: (index: number) => void,
  keyPrefix: string,
): ReactNode[] {
  const out: ReactNode[] = [];
  const regex = /\[(\d+)\]/g;
  let lastEnd = 0;
  let key = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const idx = Number(m[1]);
    const known = indexSet.has(idx);
    if (m.index > lastEnd) {
      // A known marker becomes a superscript pill with its OWN leading
      // margin, so the prose space that preceded "[N]" would double up. Drop
      // exactly one trailing space before it — otherwise every citing line
      // renders as "trending today ① . The", with a floating gap before the
      // punctuation that follows.
      const chunk = text.slice(lastEnd, m.index);
      const trimmed = known ? chunk.replace(/ $/, "") : chunk;
      if (trimmed.length > 0) {
        out.push(
          <Fragment key={`${keyPrefix}-t-${key++}`}>{trimmed}</Fragment>,
        );
      }
    }
    if (known) {
      out.push(
        <button
          key={`${keyPrefix}-c-${key++}`}
          type="button"
          onClick={() => onClick(idx)}
          className="relative -top-[0.35em] ml-0.5 inline-flex h-3.5 min-w-[0.875rem] items-center justify-center rounded-full bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] px-[3px] align-baseline text-[9px] font-semibold leading-none text-[var(--link)] transition-colors hover:bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
          aria-label={`Jump to source ${idx}`}
        >
          {idx}
        </button>,
      );
    } else {
      // Unknown index — render as-is so the agent's literal text is preserved.
      out.push(<Fragment key={`${keyPrefix}-u-${key++}`}>{m[0]}</Fragment>);
    }
    lastEnd = regex.lastIndex;
  }
  if (lastEnd < text.length) {
    out.push(<Fragment key={`${keyPrefix}-t-${key++}`}>{text.slice(lastEnd)}</Fragment>);
  }
  return out;
}

/**
 * Recursively walk a React children tree — as produced by react-markdown's
 * per-tag component overrides below — applying `splitCitations` to every
 * plain-string child found at any depth, so a `[3]` still resolves to a
 * clickable anchor even nested inside **bold**, a list item, or a table
 * cell. Non-string children (nested elements) are cloned with their own
 * children recursively processed; anything else (numbers, null, etc)
 * passes through untouched.
 *
 * Not applied to `code`/`pre` (see citationComponents) — a citation marker
 * inside a code block is source text, not prose, and converting it would be
 * semantically wrong.
 */
function withCitations(
  children: ReactNode,
  indexSet: Set<number>,
  onClick: (index: number) => void,
  keyPrefix: string,
): ReactNode {
  return Children.map(children, (child, i) => {
    if (typeof child === "string") {
      return splitCitations(child, indexSet, onClick, `${keyPrefix}-${i}`);
    }
    if (isValidElement<{ children?: ReactNode }>(child)) {
      if (child.props.children === undefined) return child;
      return cloneElement(child, {
        children: withCitations(child.props.children, indexSet, onClick, `${keyPrefix}-${i}`),
      });
    }
    return child;
  });
}

/**
 * Recursively collect the literal text of a hast node tree — used to pull a
 * fenced code block's raw text out for the copy bubble. Reads straight from
 * the node react-markdown hands the `pre` component (passNode is on by
 * default — see react-markdown/lib/index.js), not the rendered React output,
 * so it works whether or not the fence carries a `language-*` tag and is
 * robust to any future rehype plugin splitting the text into multiple nodes
 * (e.g. syntax highlighting): it just concatenates every text leaf found.
 */
function hastText(node: unknown): string {
  if (node == null || typeof node !== "object") return "";
  const n = node as { type?: string; value?: unknown; children?: unknown[] };
  if (n.type === "text" && typeof n.value === "string") return n.value;
  if (Array.isArray(n.children)) return n.children.map(hastText).join("");
  return "";
}

/**
 * Copy `text` to the clipboard. Prefers the async Clipboard API; falls back
 * to the classic hidden-textarea + `execCommand("copy")` trick for browsers
 * or contexts (e.g. non-HTTPS, permission-denied) where `navigator.clipboard`
 * is unavailable or rejects. Returns whether the copy actually succeeded so
 * the caller can decide whether to show "Copied".
 */
async function copyPlainText(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the legacy fallback below.
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "-9999px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/** How long the "Copied" state shows before reverting to "Copy". */
const COPY_RESET_MS = 2000;

/**
 * Floating "Copy" pill rendered top-right of every fenced code block (see
 * the `pre` override in `citationComponents`) — one click copies the whole
 * block's raw text, flips to "Copied" for `COPY_RESET_MS`, then reverts.
 * Absolutely positioned inside the block's `relative` wrapper; the `pre`
 * element reserves matching right-padding so the pill never overlaps a
 * short one-line script.
 */
function CodeBlockCopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const resetTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimeoutRef.current) clearTimeout(resetTimeoutRef.current);
    };
  }, []);

  async function handleClick() {
    const ok = await copyPlainText(text);
    if (!ok) return;
    setCopied(true);
    if (resetTimeoutRef.current) clearTimeout(resetTimeoutRef.current);
    resetTimeoutRef.current = setTimeout(() => setCopied(false), COPY_RESET_MS);
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full border border-themed surface-card px-2 py-0.5 text-[10px] font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
    >
      {copied ? (
        <>
          <Check className="h-3 w-3" aria-hidden />
          Copied
        </>
      ) : (
        <>
          <Copy className="h-3 w-3" aria-hidden />
          Copy
        </>
      )}
    </button>
  );
}

/**
 * react-markdown `components` overrides: styles every markdown construct to
 * match the existing answer-bubble type scale (no @tailwindcss/typography
 * plugin in this repo, so each tag gets its own Tailwind utility classes),
 * and routes every tag's children through `withCitations` so [N] anchors
 * keep working inside markdown — except `code`/`pre`, whose contents render
 * verbatim.
 */
function citationComponents(
  indexSet: Set<number>,
  onClick: (index: number) => void,
): Components {
  const wrap = (children: ReactNode, keyPrefix: string) =>
    withCitations(children, indexSet, onClick, keyPrefix);

  return {
    p: ({ children }) => <p className="mb-2 leading-relaxed last:mb-0">{wrap(children, "p")}</p>,
    ul: ({ children }) => (
      <ul className="mb-2 ml-4 list-disc space-y-0.5 last:mb-0">{children}</ul>
    ),
    ol: ({ children }) => (
      <ol className="mb-2 ml-4 list-decimal space-y-0.5 last:mb-0">{children}</ol>
    ),
    li: ({ children }) => <li className="leading-relaxed">{wrap(children, "li")}</li>,
    h1: ({ children }) => (
      <h1 className="mb-1.5 mt-2 text-base font-semibold text-themed first:mt-0">
        {wrap(children, "h1")}
      </h1>
    ),
    h2: ({ children }) => (
      <h2 className="mb-1.5 mt-2 text-[15px] font-semibold text-themed first:mt-0">
        {wrap(children, "h2")}
      </h2>
    ),
    h3: ({ children }) => (
      <h3 className="mb-1 mt-2 text-sm font-semibold text-themed first:mt-0">
        {wrap(children, "h3")}
      </h3>
    ),
    h4: ({ children }) => (
      <h4 className="mb-1 mt-2 text-sm font-semibold text-themed first:mt-0">
        {wrap(children, "h4")}
      </h4>
    ),
    h5: ({ children }) => (
      <h5 className="mb-1 mt-2 text-sm font-semibold text-themed first:mt-0">
        {wrap(children, "h5")}
      </h5>
    ),
    h6: ({ children }) => (
      <h6 className="mb-1 mt-2 text-sm font-semibold text-themed first:mt-0">
        {wrap(children, "h6")}
      </h6>
    ),
    strong: ({ children }) => (
      <strong className="font-semibold text-themed">{wrap(children, "strong")}</strong>
    ),
    em: ({ children }) => <em className="italic">{wrap(children, "em")}</em>,
    blockquote: ({ children }) => (
      <blockquote className="mb-2 border-l-2 border-[color-mix(in_srgb,var(--color-primary)_30%,transparent)] pl-2.5 italic text-themed-muted last:mb-0">
        {wrap(children, "bq")}
      </blockquote>
    ),
    a: ({ children, href }) => (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-[var(--link)] underline underline-offset-2 hover:text-[var(--color-primary)]"
      >
        {children}
      </a>
    ),
    code: ({ className, children, ...props }) => {
      const match = /language-(\w+)/.exec(className || "");
      if (!match) {
        return (
          <code
            className="rounded bg-[var(--surface-hover)] $1"
            {...props}
          >
            {children}
          </code>
        );
      }
      return (
        <code className={`font-mono text-[0.85em] ${className || ""}`} {...props}>
          {children}
        </code>
      );
    },
    pre: ({ children, node }) => {
      // Raw block text for the copy bubble, read from the untouched hast
      // node (not the rendered `children`) — see `hastText`'s docstring for
      // why. mdast-util-to-hast always appends exactly one trailing "\n" to
      // a code block's text value (its `handlers/code.js` — a rendering
      // convention, not part of what the model actually wrote), so strip
      // one to copy the script's real raw text, not text+"\n". Reserving
      // `pr-14` on the <pre> itself (not just the button's own position) is
      // what keeps the pill from overlapping a short, single-line script:
      // the block's own right padding leaves it room.
      const codeText = hastText(node).replace(/\n$/, "");
      return (
        <div className="relative mb-2 last:mb-0">
          <pre className="overflow-x-auto rounded-lg surface-card border border-themed px-3 py-2 pr-14">
            {children}
          </pre>
          {codeText.length > 0 && <CodeBlockCopyButton text={codeText} />}
        </div>
      );
    },
    table: ({ children }) => (
      <div className="mb-2 overflow-x-auto last:mb-0">
        <table className="w-full border-collapse text-left text-sm">{children}</table>
      </div>
    ),
    th: ({ children }) => (
      <th className="border-b border-themed px-2 py-1 font-semibold">{wrap(children, "th")}</th>
    ),
    td: ({ children }) => (
      <td className="border-b border-themed px-2 py-1">{wrap(children, "td")}</td>
    ),
    hr: () => <hr className="my-2 border-themed" />,
  };
}
