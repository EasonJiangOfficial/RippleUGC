"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Sparkles,
  Send,
  RotateCcw,
  History,
  Trash2,
  X,
  ChevronDown,
} from "lucide-react";
import { AskPanelFullPage } from "./AskPanelFullPage";
import { AskProposalCard } from "./AskProposalCard";
import type { AskCitation } from "@/lib/inspiration/ask";
// Shared leaf — both this panel and AskPanelFullPage import from it instead
// of from each other. See ./ask-shared.tsx for why (TDZ import cycle).
import {
  AnswerWithCitations,
  AskEscalateButton,
  AskFailureNotice,
  AskStarters,
  AskWaitingBubble,
  SourcesRail,
  ASK_STILL_RUNNING_NOTICE,
  relativeTime,
  buildAskSuggestions,
  buildAskActionSuggestions,
  type ChatTurn,
  type HistoryItem,
} from "./ask-shared";
export type { ChatTurn, HistoryItem } from "./ask-shared";
// Imported from the leaf module (not "@/lib/inspiration/ask", which pulls in
// "@/lib/prisma") so this client component doesn't ship Prisma to the
// browser. See lib/inspiration/ask-citations.ts.
import { sanitizeAskCitations } from "@/lib/inspiration/ask-citations";
// Client-safe constant only (no Prisma/server imports) — see its own doc.
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
// The intent router. PURE and client-safe on purpose (it deliberately does not
// import lib/inspiration/ask-links, which would drag Prisma into the browser).
import {
  classifyRippleAgentRoute,
  referencesSpecificVideos,
  type RippleAgentAccess,
  type RippleAgentRoute,
} from "@/lib/agent/ripple-agent-route";
// PURE and client-safe, same module and same reason as the router above: the
// worker hands the proposal id back INSIDE the answer text (there is no column
// and no poll-response field for it), so the marker is split off here, at the
// read. See `extractAskProposalMarker`.
import { extractAskProposalMarker } from "@/lib/inspiration/ask-intent";



interface HistoryListResponse {
  items: HistoryItem[];
  nextCursor: string | null;
}

/** The subset of GET /api/campaigns rows the contextual suggestion chips
 *  need — same shape/filter as AddToPlannerSlideout's CampaignWire. */
interface AskCampaignWire {
  readonly id: string;
  readonly name: string;
  readonly brand?: { readonly orgType?: string | null } | null;
}

/** The subset of GET /api/inspiration/niches rows the chips need. */
interface AskNicheWire {
  readonly id: string;
  readonly name: string;
}


// Poll cadence, deadline, and failure tolerance all come from the
// client-safe budgets module, which is drift-guarded against the worker's
// real timeouts (lib/inspiration/__tests__/ask-budgets.test.ts). There is
// deliberately no magic literal here: a hand-tuned `3 * 60 * 1000` against an
// 18-minute worker lock is the exact bug that module exists to prevent.
import {
  ASK_POLL_DEADLINE_MS,
  ASK_POLL_MAX_CONSECUTIVE_FAILURES,
  askPollIntervalMs,
  isTerminalAskPollStatus,
} from "@/lib/inspiration/ask-budgets";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Thrown when the client stops watching a still-running ask. Distinct from a
 * real error so the panel can say "still running, check History" instead of
 * inviting a retry that would bill a second research run.
 */
class AskStillRunningError extends Error {
  constructor() {
    super(ASK_STILL_RUNNING_NOTICE);
    this.name = "AskStillRunningError";
  }
}

/**
 * A poll response that retrying can never fix — the row is gone (404) or the
 * session is no longer authorized (401/403). Bypasses the consecutive-failure
 * tolerance, which exists for transient network trouble only.
 */
class AskTerminalPollError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AskTerminalPollError";
  }
}

/** Cancellation token for one poll run — flipped on unmount, on a new
 *  question, and whenever a different thread is loaded. */
interface PollToken {
  cancelled: boolean;
}

interface AskStartResponse {
  id: string;
  status: "pending" | "done" | "failed";
  citations: AskCitation[];
}

interface AskPollResponse {
  id: string;
  status: "pending" | "done" | "failed";
  answer: string | null;
  /** Persisted citations — present once the citations column ships; absent
   *  on any older API response shape. Always sanitized server-side, but
   *  re-sanitized here too since this crossed the wire as JSON. */
  citations?: AskCitation[];
  /**
   * ⛔ THERE IS NO `proposalId` FIELD, AND ADDING ONE WOULD BE THE WRONG FIX.
   * `TrendAskQuery.answer` is the worker's ONLY channel to this panel, so a
   * proposal id travels INSIDE `answer` as a trailing marker and is split off
   * by `extractAskProposalMarker`. See its docblock in
   * lib/inspiration/ask-intent.ts.
   */
}

/** Shape of GET /api/inspiration/ask/[id] — the poll route, also used to
 *  fetch a single history entry's citations on demand (see
 *  `loadHistoryEntry`). */
interface AskEntryResponse extends AskPollResponse {
  question: string;
  createdAt: string;
}


/**
 * Ask panel — the hero of the Inspiration page. A RAG research console: ask a
 * question, the agent answers grounded in real trending videos, creators, and
 * formats and cites them.
 *
 * The metered LLM call runs on the Railway worker rather than in the Vercel
 * function (it routinely exceeds any serverless execution budget), so the flow
 * is async: POST /api/inspiration/ask does the retrieval inline, creates a
 * pending row, enqueues the job and returns the row id plus the citations the
 * answer will cite; the client then polls GET /api/inspiration/ask/[id].
 *
 * ─── The wait is LONG, and that shapes everything below ────────────────────
 * The worker's budget is up to 18 minutes (link resolution + the web-tier LLM
 * timeout + lock slack — see lib/inspiration/ask-budgets.ts), behind a
 * `concurrency: 1` queue. So:
 *  - The poll deadline is derived from that budget, never hand-tuned. It used
 *    to be 3 minutes, i.e. shorter than a TYPICAL generative ask, and the
 *    timeout copy said "please try again" — which created a second row, a
 *    second job (`jobId` is per-row, so nothing dedupes), a second metered
 *    call, and consumed another of the 10 hourly slots, for an answer that had
 *    already been paid for.
 *  - The poll interval backs off; a few consecutive network blips are absorbed
 *    rather than throwing away an in-flight answer.
 *  - Leaving the page mid-ask is the NORMAL case, so a pending ask is restored
 *    and resumed on mount, and pending history rows resume on click instead of
 *    rendering an empty bubble forever.
 *  - The composer stays enabled for drafting while an answer is in flight
 *    (only the send button is held, so a second billed ask can't be fired).
 *
 * History: a collapsible drawer lists the user's past questions fetched from
 * GET /api/inspiration/ask. Clicking a past item loads it back into the panel.
 * Each item has a trash affordance that calls DELETE /api/inspiration/ask/[id]
 * with optimistic removal.
 */
export interface AskPanelProps {
  /**
   * Render ONLY the full-screen takeover, controlled by the caller, with no
   * inline hero console. This is how the global Ripple trigger
   * (components/help/HelpWidget.tsx) reuses this component: all of the
   * conversation, polling, history and suggestion machinery lives here and is
   * not worth a second copy, but the widget has no page to sit inside.
   *
   * Absent (the inspiration page) keeps the historical behaviour exactly:
   * inline console that expands on composer focus.
   */
  takeover?: { open: boolean; onClose: () => void };
  /**
   * Which agent this creator gets. Defaults to "full" so every existing call
   * site and both review harnesses render EXACTLY as they do today —
   * `InspirationCreatorsPage` passes the real level down (2026-08-29: resolved
   * from `proFeaturesAvailable` / `softwareFeaturesAvailable`, the server's own
   * predicates), so the default is only ever a test-harness convenience.
   *
   * ⚠️ PASSED IN, NEVER FETCHED HERE. Adding a `/api/user/plan` fetch to this
   * component's mount would mean every AskPanel test's fetch mock (which throws
   * on an unhandled URL, by design) needing a new branch, and it would make the
   * plan a second source of truth alongside the caller's.
   */
  access?: RippleAgentAccess;
  /** Opens the feedback form. See AskPanelFullPageProps.onOpenFeedback. */
  onOpenFeedback?: () => void;
}

export function AskPanel({
  takeover,
  access = "full",
  onOpenFeedback,
}: AskPanelProps = {}) {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Non-error status copy (e.g. "still running, check History"). Rendered in
   *  a muted tone — a still-running ask is not a failure. */
  const [notice, setNotice] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const hasConversation = turns.length > 0 || loading;
  // Guards the async citations fetch in `loadHistoryEntry` against a stale
  // response landing after the user has already opened a different entry or
  // started a new question — only the most recent request's result applies.
  const historyEntryRequestRef = useRef(0);

  // ── In-flight ask ────────────────────────────────────────────────────────
  // Citations come back from the POST (or from the first poll tick on a
  // resumed ask) and are rendered DURING the wait — the route's contract has
  // always said the client does this; it just didn't.
  const [pendingCitations, setPendingCitations] = useState<AskCitation[]>([]);
  /**
   * The ask being waited on is LINK-ONLY — retrieval was skipped, so the wait
   * bubble must not claim to be researching the corpus for several minutes.
   * Derived from the same pure classifier the server uses
   * (lib/agent/ripple-agent-route.ts#referencesSpecificVideos), so the copy can never
   * disagree with what the route actually did. Defaults false on a RESUMED
   * ask, whose question this component never saw — the honest fallback is the
   * generic research copy, not a guess.
   */
  const [linkOnlyWait, setLinkOnlyWait] = useState(false);
  /** Wall-clock start of the current wait, or null when nothing is running. */
  const [waitStartedAt, setWaitStartedAt] = useState<number | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  /** Cancellation token for the live poll loop; flipped on unmount, on a new
   *  question, and when a different thread is loaded. */
  const pollTokenRef = useRef<PollToken | null>(null);
  /**
   * ⚠️ A REF, NOT `busy` — and that is the whole point.
   *
   * `busy` is React state, so it does not change until React re-renders. Two
   * events in the SAME frame (a double click on send, Enter held down, a
   * command that also focuses and submits) both read `busy === false` and both
   * submit. That is two rows, two worker jobs, and two of the hourly Ask slots
   * burned for one answer.
   *
   * A ref is checked and set SYNCHRONOUSLY, before any `await`, so the second
   * event in the frame sees the claim the first one made. Claimed in the two
   * LEAVES (`submitHelp` / `submitResearch`), not in `submit()`, because
   * `submitResearch` is also reachable directly from the escalate button under
   * a help answer.
   */
  const submittingRef = useRef(false);
  /** Last engine that actually answered. Follow-ups inherit it. */
  const lastRouteRef = useRef<RippleAgentRoute | null>(null);

  const cancelActivePoll = useCallback(() => {
    if (pollTokenRef.current) pollTokenRef.current.cancelled = true;
    pollTokenRef.current = null;
  }, []);

  // Unmount cleanup — the poll loop is a plain async while-loop, so without
  // this it keeps fetching (and calling setState) after the panel is gone.
  useEffect(() => cancelActivePoll, [cancelActivePoll]);

  // Elapsed clock for the wait state. One interval for the whole wait, torn
  // down as soon as the ask resolves.
  useEffect(() => {
    if (waitStartedAt === null) {
      setElapsedMs(0);
      return;
    }
    setElapsedMs(Date.now() - waitStartedAt);
    const timer = setInterval(
      () => setElapsedMs(Date.now() - waitStartedAt),
      1000,
    );
    return () => clearInterval(timer);
  }, [waitStartedAt]);

  // History drawer state.
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyNextCursor, setHistoryNextCursor] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Full-page chat takeover — focusing the composer expands the console into
  // a ChatGPT/Claude-style full-page experience (see AskPanelFullPage).
  // `activeThreadId` highlights the loaded thread in the full-page sidebar;
  // it tracks the same turns/history state the inline console already owns,
  // so collapsing back to inline restores everything exactly as it was.
  const [selfExpanded, setSelfExpanded] = useState(false);
  // In takeover mode the CALLER owns open/closed; otherwise this component
  // does. One expression so every downstream branch reads the same flag.
  const expanded = takeover ? takeover.open : selfExpanded;
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);

  /**
   * A help answer is STREAMING from POST /api/help/chat.
   *
   * Deliberately NOT `loading`: that flag drives `AskWaitingBubble`, whose copy
   * ("Deep research can take several minutes. You can leave this page") is true
   * of the research path and a lie about a one-second help answer. The help
   * answer instead appears as an assistant turn that fills in as it streams,
   * which is what the old help popover did and what people expect from a chat.
   * Both flags hold the send button, so a second call can never be fired down
   * either path.
   */
  const [helpStreaming, setHelpStreaming] = useState(false);
  const busy = loading || helpStreaming;

  /** Research is a MAX-tier feature; the help path is on every plan. */
  const canResearch = access !== "help";

  // Contextual suggestion chips — the creator's own campaigns + niches, fed
  // into the pure `buildAskSuggestions` builder (see ./ask-shared.tsx for the
  // cap/ordering rule). Fetched ONCE here and passed down to
  // AskPanelFullPage so both surfaces render the identical chip set instead
  // of each fetching (and each risking a different fallback moment).
  // Carries `id` alongside `name` purely so AskProposalCard can NAME the
  // campaign a proposal lands in — the confirm card must say which campaign
  // before the click, the proposal blob carries only the id, and this list is
  // already in memory. `buildAskSuggestions` ignores the extra field.
  const [suggestionCampaigns, setSuggestionCampaigns] = useState<
    { id: string; name: string }[]
  >([]);
  const [suggestionNiches, setSuggestionNiches] = useState<{ name: string }[]>(
    [],
  );
  /**
   * `campaignId -> name`, for `AskProposalCard`'s summary block. Derived from
   * the list ALREADY fetched above rather than fetched again: the confirm card
   * must NAME the deal before the click, and the proposal blob carries only an
   * id. Empty until that fetch answers, which the card reports honestly.
   */
  const campaignNames = useMemo(
    () => Object.fromEntries(suggestionCampaigns.map((c) => [c.id, c.name])),
    [suggestionCampaigns],
  );

  useEffect(() => {
    let cancelled = false;

    // Independent try/catch per source: one endpoint failing (or still being
    // in flight) must not blank out data the other endpoint already
    // returned — buildAskSuggestions degrades gracefully either way, down to
    // the general chips alone if BOTH stay empty.
    (async () => {
      try {
        const res = await fetch("/api/campaigns");
        if (cancelled || !res.ok) return;
        const data = (await res.json()) as readonly AskCampaignWire[];
        // Same COMMUNITY-org filter as AddToPlannerSlideout — a metrics-only
        // community campaign isn't something to "ask about" here either.
        setSuggestionCampaigns(
          data
            .filter((c) => c.brand?.orgType !== COMMUNITY_ORG_TYPE)
            .map((c) => ({ id: c.id, name: c.name })),
        );
      } catch {
        // Leave suggestionCampaigns empty — general chips still show.
      }
    })();

    (async () => {
      try {
        const res = await fetch("/api/inspiration/niches");
        if (cancelled || !res.ok) return;
        const data = (await res.json()) as { niches: readonly AskNicheWire[] };
        setSuggestionNiches(data.niches.map((n) => ({ name: n.name })));
      } catch {
        // Leave suggestionNiches empty — general chips still show.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // Niches ONLY: since the 2026-09-02 cut to four starters the two question
  // chips are the niche one and a general one, so campaigns no longer feed
  // this builder (they still feed the write pills below). See ask-shared.tsx.
  const suggestions = useMemo(
    () => buildAskSuggestions({ niches: suggestionNiches }),
    [suggestionNiches],
  );

  /**
   * The WRITE starters, off the SAME two fetches. Computed here for the same
   * reason `suggestions` is: one list, one fallback moment, both surfaces.
   */
  const actionSuggestions = useMemo(
    () =>
      buildAskActionSuggestions({
        campaigns: suggestionCampaigns,
        niches: suggestionNiches,
      }),
    [suggestionCampaigns, suggestionNiches],
  );

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [turns, loading]);

  /**
   * Resume an ask that was already in flight when this panel mounted.
   *
   * At 2–18 minutes per answer, reloading or navigating away mid-ask is the
   * NORMAL case, not an edge case. Polling used to live entirely inside
   * `submit()`, so a reload returned an empty console and the paid answer was
   * silently lost until the user happened to open History and click the row —
   * which, before this fix, rendered an empty grey bubble forever.
   *
   * The first history page is fetched on mount regardless (it also primes the
   * drawer and the full-page sidebar); if the newest row is still `pending`,
   * its question is restored into the conversation and polling resumes.
   */
  useEffect(() => {
    // A help-only account has no research history and the route would 403 —
    // fetching it anyway would paint a red error in the sidebar for a creator
    // who is not being refused anything they asked for.
    if (!canResearch) return;
    let cancelled = false;
    (async () => {
      const items = await loadHistoryPage();
      if (cancelled || !items) return;
      const newest = items[0];
      if (newest?.status !== "pending") return;
      setActiveThreadId(newest.id);
      setTurns([{ role: "user", text: newest.question }]);
      // Citations aren't in the list payload; the first poll tick carries the
      // persisted ones (the [id] route serves them even while pending).
      void runAsk(newest.id, []);
    })();
    return () => {
      cancelled = true;
    };
    // Mount-only: this is a resume, not a subscription.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Fetch the first page of history when the drawer opens. A cached list
   *  holding a `pending` row is refetched — otherwise a row that finished
   *  while the drawer was closed never flips to done without a hard reload. */
  async function openHistory() {
    setHistoryOpen(true);
    if (historyItems.length === 0 || historyItems.some((i) => i.status === "pending")) {
      await loadHistoryPage();
    }
  }

  /** Reset to a blank conversation — shared by the inline "New question"
   *  button and the full-page sidebar's "New chat" button. */
  function startNewChat() {
    cancelActivePoll();
    setTurns([]);
    setError(null);
    setNotice(null);
    setLoading(false);
    setWaitStartedAt(null);
    setPendingCitations([]);
    setActiveThreadId(null);
  }

  /** Focusing the composer expands into full-page mode. Lazily loads the
   *  first page of history (same guard as `openHistory`, including the
   *  pending-row refresh) so the sidebar isn't empty — or stale — on expand. */
  function expandToFullPage() {
    setSelfExpanded(true);
    if (!canResearch) return;
    if (historyLoading) return;
    if (historyItems.length === 0 || historyItems.some((i) => i.status === "pending")) {
      void loadHistoryPage();
    }
  }

  /** Returns the fetched page (first page only) so callers can inspect it —
   *  the mount-time resume needs the newest row's status. */
  async function loadHistoryPage(cursor?: string): Promise<HistoryItem[] | null> {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const url = new URL("/api/inspiration/ask", window.location.origin);
      if (cursor) url.searchParams.set("before", cursor);
      const res = await fetch(url.toString());
      const data = (await res.json()) as HistoryListResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data.error ?? "Failed to load history.");
      }
      setHistoryItems((prev) => (cursor ? [...prev, ...data.items] : data.items));
      setHistoryNextCursor(data.nextCursor);
      return cursor ? null : data.items;
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : "Failed to load history.");
      return null;
    } finally {
      setHistoryLoading(false);
    }
  }

  /** Optimistically remove an item, then call DELETE. */
  async function deleteHistoryItem(id: string) {
    setHistoryItems((prev) => prev.filter((i) => i.id !== id));
    try {
      await fetch(`/api/inspiration/ask/${id}`, { method: "DELETE" });
    } catch {
      // If the delete fails, reload to restore the actual state.
      await loadHistoryPage();
    }
  }

  /**
   * Load a past Q&A back into the panel conversation. GET /api/inspiration/ask
   * (the history list) intentionally omits citations to keep the drawer's
   * list payload small (up to 50 rows/page) — a single entry's citations are
   * fetched on demand here, from GET /api/inspiration/ask/[id], the same
   * route the live poll uses. A legacy row (created before the citations
   * column existed) or a failed fetch both resolve to no citations, same as
   * today's behavior — bare [n] text, no Sources rail, no crash.
   */
  async function loadHistoryEntry(item: HistoryItem) {
    setHistoryOpen(false);
    setError(null);
    setNotice(null);
    setActiveThreadId(item.id);
    // Invalidate any in-flight citations fetch from a previously clicked entry.
    historyEntryRequestRef.current++;
    cancelActivePoll();

    // A pending row is an ANSWER STILL BEING PAID FOR, not a dead end. It used
    // to render turns as [question, empty assistant bubble] and return early
    // without ever touching `loading` — an empty grey bubble, forever, with no
    // way back short of a hard reload. Resume watching it instead.
    if (item.status === "pending") {
      setTurns([{ role: "user", text: item.question }]);
      void runAsk(item.id, []);
      return;
    }

    setLoading(false);
    setWaitStartedAt(null);
    setPendingCitations([]);

    const failed = item.status === "failed";
    // A past ask can carry a proposal that is still alive (the blob lives an
    // hour), so the card is offered again on a reload. If the hour has passed
    // the card itself says so and offers a fresh ask — see AskProposalCard.
    const past = extractAskProposalMarker(item.answer);
    setTurns([
      { role: "user", text: item.question },
      {
        role: "assistant",
        text: past.text,
        citations: [],
        failed,
        ...(failed || !past.proposalId ? {} : { proposalId: past.proposalId }),
      },
    ]);

    // A failed row carries the worker's canned apology, not an answer — it
    // renders through AskFailureNotice, which has no Sources rail, so there
    // is nothing to fetch citations for.
    if (failed || !item.answer) return;

    const requestId = ++historyEntryRequestRef.current;
    try {
      const res = await fetch(`/api/inspiration/ask/${item.id}`);
      const data = (await res.json()) as AskEntryResponse & { error?: string };
      if (!res.ok) return;
      if (historyEntryRequestRef.current !== requestId) return; // superseded
      const citations = sanitizeAskCitations(data.citations);
      setTurns((prev) =>
        prev.map((turn, i) =>
          i === 1 && turn.role === "assistant" ? { ...turn, citations } : turn,
        ),
      );
    } catch {
      // Network failure — leave citations empty rather than crash; the
      // answer text and inline [n] markers still render.
    }
  }

  /**
   * Poll the Ask query until it resolves to `done`/`failed`, the deadline
   * passes, or the run is cancelled (returns null).
   *
   * Three changes from the version this replaces, all of which cost real
   * money when they were missing:
   *  - The deadline is `ASK_POLL_DEADLINE_MS` (worker lock duration + grace),
   *    not a 3-minute literal shorter than a typical generative ask.
   *  - The interval backs off (see `askPollIntervalMs`) — 1.5s across an
   *    18-minute wait is ~740 requests for one answer.
   *  - A single `!res.ok`, a dropped connection, or a JSON parse blip no
   *    longer throws the whole in-flight answer away; only
   *    `ASK_POLL_MAX_CONSECUTIVE_FAILURES` in a row does. 401/403/404 mean the
   *    row is genuinely unreachable and are terminal immediately.
   */
  async function pollForAnswer(
    id: string,
    token: PollToken,
    onTick: (citations?: AskCitation[]) => void,
  ): Promise<AskPollResponse | null> {
    const startedAt = Date.now();
    const deadline = startedAt + ASK_POLL_DEADLINE_MS;
    let consecutiveFailures = 0;

    while (Date.now() < deadline) {
      await sleep(askPollIntervalMs(Date.now() - startedAt));
      if (token.cancelled) return null;

      let data: (AskPollResponse & { error?: string }) | null = null;
      try {
        const res = await fetch(`/api/inspiration/ask/${id}`);
        if (isTerminalAskPollStatus(res.status)) {
          throw new AskTerminalPollError(
            "That question is no longer available.",
          );
        }
        const body = (await res.json()) as AskPollResponse & { error?: string };
        if (!res.ok) throw new Error(body?.error ?? "The assistant could not respond.");
        data = body;
      } catch (err) {
        if (err instanceof AskTerminalPollError) throw err;
        consecutiveFailures++;
        if (consecutiveFailures >= ASK_POLL_MAX_CONSECUTIVE_FAILURES) throw err;
        continue;
      }

      consecutiveFailures = 0;
      if (token.cancelled) return null;
      onTick(data.citations);
      if (data.status === "done" || data.status === "failed") return data;
    }

    throw new AskStillRunningError();
  }

  /**
   * Watch one ask through to a terminal state and fold the result into the
   * conversation. Owns the whole wait lifecycle (loading flag, elapsed clock,
   * pending citations, cancellation), so every entry point — a fresh submit,
   * a mount-time resume, a click on a pending history row — behaves
   * identically.
   */
  async function runAsk(
    id: string,
    seedCitations: AskCitation[],
    resolvedImmediately = false,
  ) {
    cancelActivePoll();
    const token: PollToken = { cancelled: false };
    pollTokenRef.current = token;

    setLoading(true);
    setError(null);
    setNotice(null);
    setPendingCitations(seedCitations);
    setWaitStartedAt(Date.now());

    // The POST's citations are the ones the answer will cite, but a resumed
    // ask never saw that response — take them off the first poll tick that
    // carries any, so the Sources rail is populated during the wait either way.
    const absorbCitations = (citations?: AskCitation[]) => {
      const sanitized = sanitizeAskCitations(citations);
      if (sanitized.length === 0) return;
      setPendingCitations((prev) => (prev.length > 0 ? prev : sanitized));
    };

    try {
      let result: AskPollResponse | null;
      if (resolvedImmediately) {
        const res = await fetch(`/api/inspiration/ask/${id}`);
        result = (await res.json()) as AskPollResponse;
      } else {
        result = await pollForAnswer(id, token, absorbCitations);
      }
      if (token.cancelled || result === null) return;

      // Prefer the citations returned inline by the POST response; fall back
      // to the poll response's persisted citations if those are empty (e.g. a
      // future response shape omits them, or in-memory state was lost) — the
      // [id] route persists + re-serves the same citations either way. BOTH
      // branches go through the sanitizer: it is the single place that
      // guarantees a citation's declared array fields are really arrays, and
      // the POST body is no more trustworthy than the persisted column (an
      // older deploy still serving the previous citation shape returns it
      // inline too).
      const persisted = sanitizeAskCitations(result.citations);
      const citations = seedCitations.length > 0 ? seedCitations : persisted;
      const failed = result.status === "failed";

      // The marker is ALWAYS stripped, whether or not this panel renders a
      // card, so an answer never shows a raw `[[ripple-proposal:…]]` token.
      const answered = extractAskProposalMarker(result!.answer);
      setTurns((prev) => [
        ...prev,
        {
          role: "assistant",
          text: answered.text,
          citations: failed ? [] : citations,
          failed,
          ...(failed || !answered.proposalId
            ? {}
            : { proposalId: answered.proposalId }),
        },
      ]);

      // Reflect the terminal state on the matching history row (added
      // optimistically by `submit`, or already present from a resume) so the
      // drawer/sidebar don't keep showing a stale "pending" badge.
      setHistoryItems((prev) =>
        prev.map((i) =>
          i.id === id ? { ...i, answer: result!.answer, status: result!.status } : i,
        ),
      );
    } catch (err) {
      if (token.cancelled) return;
      if (err instanceof AskStillRunningError) {
        setNotice(err.message);
      } else {
        setError(err instanceof Error ? err.message : "Something went wrong.");
      }
    } finally {
      if (!token.cancelled) {
        setLoading(false);
        setWaitStartedAt(null);
        setPendingCitations([]);
        setLinkOnlyWait(false);
        pollTokenRef.current = null;
      }
    }
  }

  /**
   * ═══ THE ROUTER. ONE BOT TO THE USER, TWO PATHS UNDERNEATH ════════════════
   *
   * Everything the creator types (and every chip and command) comes through
   * here, and `resolveRoute` decides which engine answers: the fast help
   * stream or the queued research job. That decision is made by a model now
   * (POST /api/agent/route-intent — see lib/agent/ripple-agent-llm-route.ts for
   * the owner ruling that replaced the keyword list), with
   * `classifyRippleAgentRoute` kept as the deterministic fallback for every
   * case where the model is unavailable, too slow, or unsure. See
   * lib/agent/ripple-agent-route.ts for that fallback's rule and for why the
   * ambiguous case resolves FAST.
   *
   * The two paths were never merged into one engine, and merging them would be
   * the regression: the research path is a queued background job with an
   * 18-minute budget and a per-hour slot limit, so sending "how do I connect
   * TikTok?" down it would turn a one-second answer into a multi-minute one and
   * burn a slot for it.
   *
   * A creator with no research entitlement is routed to help unconditionally —
   * not refused. The help agent has always been available on every plan, and
   * the tier plate plus the docked upgrade notice already say what the next
   * plan up adds. Sending them into a 403 instead would be a dead end.
   */
  async function submit(question: string) {
    const trimmed = question.trim();
    if (!trimmed || busy) return;
    // No research entitlement means there is nothing to decide and no reason
    // to spend a provider call deciding it — help is the only engine this
    // creator has. Keeping this check FIRST is also what stops the classifier
    // becoming a way for a non-Max account to probe the research path.
    if (!canResearch) {
      await submitHelp(trimmed);
      return;
    }
    const route = await resolveRoute(trimmed);
    lastRouteRef.current = route;
    if (route === "help") {
      await submitHelp(trimmed);
      return;
    }
    await submitResearch(trimmed);
  }

  /**
   * Ask the model-backed classifier which engine should answer, and fall back
   * to the pure keyword classifier whenever it has nothing to say.
   *
   * ⚠️ The fallback is not a formality — it is the floor the whole design
   * rests on. `POST /api/agent/route-intent` answers `{decision: null}` for
   * every failure it can have (provider down, rate limit, timeout, unreadable
   * completion, low confidence), so this function's `?? classify...` branch is
   * the ordinary path whenever Groq is unavailable, not an error case. Nothing
   * user-visible changes when it fires except routing accuracy, which is
   * exactly the pre-existing behaviour.
   *
   * A thrown fetch (offline, aborted navigation) resolves the same way, which
   * is why the catch swallows rather than reporting: a routing decision the
   * creator never asked for must never become an error message they have to
   * read.
   */
  async function resolveRoute(trimmed: string): Promise<RippleAgentRoute> {
    try {
      const res = await fetch("/api/agent/route-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: trimmed,
          priorRoute: lastRouteRef.current,
        }),
      });
      if (res.ok) {
        const body = (await res.json()) as {
          decision?: { route?: RippleAgentRoute } | null;
        };
        const route = body.decision?.route;
        if (route === "help" || route === "research") return route;
      }
    } catch {
      // Deliberately silent — see the docblock.
    }
    return classifyRippleAgentRoute(trimmed, lastRouteRef.current);
  }

  /**
   * The FAST path: POST /api/help/chat, streamed straight into the last
   * assistant turn. No queue, no polling, no citations — the help brain is a
   * static product description (lib/help/system-prompt.ts), so there is
   * nothing to cite and nothing to wait for.
   *
   * The turn is tagged `helpRouted` so the thread can offer a one-click
   * escalation to real research underneath it.
   */
  async function submitHelp(trimmed: string) {
    // Synchronous claim — see `submittingRef`.
    if (submittingRef.current) return;
    submittingRef.current = true;
    historyEntryRequestRef.current++;
    cancelActivePoll();
    setError(null);
    setNotice(null);
    setInput("");

    // Prior turns as the help route's `history` shape. Capped at the route's
    // own maximum so a long thread cannot 400 the request, and the tail is what
    // is kept because recency is what a follow-up depends on.
    const history = turns
      .filter((t) => t.text.trim().length > 0)
      .slice(-20)
      .map((t) => ({ role: t.role, content: t.text }));

    setTurns((prev) => [
      ...prev,
      { role: "user", text: trimmed },
      { role: "assistant", text: "", helpRouted: true, sourceQuestion: trimmed },
    ]);
    setHelpStreaming(true);

    /** Replace the trailing assistant turn's text as the stream fills in. */
    const writeAnswer = (text: string) =>
      setTurns((prev) =>
        prev.map((turn, i) =>
          i === prev.length - 1 && turn.role === "assistant"
            ? { ...turn, text }
            : turn,
        ),
      );

    try {
      const res = await fetch("/api/help/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: trimmed, history }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        writeAnswer(body?.error ?? "Sorry, something went wrong. Please try again.");
        return;
      }
      const reader = res.body?.getReader();
      if (!reader) {
        writeAnswer("Sorry, something went wrong. Please try again.");
        return;
      }
      const decoder = new TextDecoder();
      let buffer = "";
      let accumulated = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith("data: ")) continue;
          const data = t.slice(6);
          if (data === "[DONE]") continue;
          try {
            const parsed = JSON.parse(data) as { content?: string };
            if (parsed.content) {
              accumulated += parsed.content;
              writeAnswer(accumulated);
            }
          } catch {
            // Skip a malformed chunk rather than dropping the whole answer.
          }
        }
      }
      if (accumulated.length === 0) {
        writeAnswer("Sorry, I could not answer that. Please try again.");
      }
    } catch {
      writeAnswer("Sorry, I could not connect. Please try again.");
    } finally {
      setHelpStreaming(false);
      submittingRef.current = false;
    }
  }

  /**
   * The RESEARCH path's entry point. Holds `submittingRef` for the whole turn,
   * so a second event in the same frame — before `loading` has rendered — can
   * never start a second queued ask.
   */
  async function submitResearch(question: string) {
    const trimmed = question.trim();
    // Synchronous claim — see `submittingRef`. `busy` is kept as well: it still
    // blocks a submit made minutes later, while the answer polls.
    if (!trimmed || busy || submittingRef.current) return;
    submittingRef.current = true;
    try {
      await runResearchTurn(trimmed);
    } finally {
      submittingRef.current = false;
    }
  }

  /**
   * The research turn itself, byte for byte the flow this component has always
   * run: POST /api/inspiration/ask, then poll GET /api/inspiration/ask/[id].
   * A pasted link is still parsed server-side and still fetched and transcribed
   * on the Railway worker; nothing about that moved.
   */
  async function runResearchTurn(trimmed: string) {
    // Invalidate any in-flight loadHistoryEntry citations fetch — a new
    // conversation is starting, so a stale response must not patch turns[1].
    historyEntryRequestRef.current++;
    cancelActivePoll();
    setError(null);
    setNotice(null);
    setInput("");
    setTurns((prev) => [...prev, { role: "user", text: trimmed }]);
    setLinkOnlyWait(referencesSpecificVideos(trimmed));
    setLoading(true);

    let start: AskStartResponse;
    try {
      const startRes = await fetch("/api/inspiration/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: trimmed,
          // "This week" means the USER'S week. Every timestamp the agent
          // filters on is a UTC instant, so the server cannot resolve a local
          // week boundary on its own — the browser is the only place that
          // knows the offset. Same field and convention as the planner's
          // /api/posts/ensure-daily call, for the same reason. See
          // lib/inspiration/ask-time.ts.
          tzOffsetMinutes: new Date().getTimezoneOffset(),
        }),
      });
      const body = (await startRes.json()) as AskStartResponse & {
        error?: string;
      };
      if (!startRes.ok) {
        throw new Error(body?.error ?? "The assistant could not respond.");
      }
      start = body;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
      setLoading(false);
      return;
    }

    setActiveThreadId(start.id);

    // Prepend the row optimistically as PENDING (the terminal status is
    // patched in by `runAsk`) so the drawer reflects the in-flight ask
    // immediately — it is the thing the user comes back to if they leave.
    setHistoryItems((prev) =>
      prev.length > 0
        ? [
            {
              id: start.id,
              question: trimmed,
              answer: null,
              status: "pending" as const,
              createdAt: new Date().toISOString(),
            },
            ...prev,
          ]
        : prev,
    );

    await runAsk(
      start.id,
      sanitizeAskCitations(start.citations),
      start.status === "done",
    );
  }

  return (
    <section aria-labelledby="ask-heading">
      {/* Inline console — hidden (not unmounted-from-DOM via early return,
          just not rendered) while the full-page takeover is open, so there
          is exactly one composer/history UI live at a time. Collapsing
          re-renders this exact tree from the same shared state, which is
          how "restores inline state exactly as it was" falls out for free. */}
      {!expanded && !takeover && (
        <>
      {/* Hero console — accent-edged surface that sets it apart from the
          standard content sections below. */}
      <div className="relative overflow-hidden rounded-2xl border border-themed surface-card">
        <div className="relative p-6 sm:p-7">
          {/* Header — stacks below `sm`. Side by side at 390px the title was
              squeezed to ~150px and broke over three lines ("Ask the /
              research / agent"); the icon and the subtitle's tail are dropped
              at that width for the same reason. */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
            <div className="flex items-start gap-3.5">
              <span className="mt-0.5 hidden h-10 w-10 shrink-0 items-center justify-center rounded-control bg-[color-mix(in_srgb,var(--color-primary)_14%,transparent)] sm:flex">
                <Sparkles
                  className="h-5 w-5 text-[var(--link)]"
                  aria-hidden
                />
              </span>
              <div className="min-w-0 space-y-1">
                <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.14em] text-[var(--text-faint)]">
                  <span
                    className="h-1 w-1 rounded-full bg-[var(--text-faint)]"
                    aria-hidden
                  />
                  {canResearch ? "Research console" : "Help console"}
                </p>
                <h2
                  id="ask-heading"
                  className="text-lg font-medium leading-tight tracking-[-0.012em] text-themed"
                >
                  {/* Only MAX gets the research agent; every other plan that
                      reaches this page (PRO, Lite UGM students) is answered by
                      the help agent, so the heading must not promise research. */}
                  {canResearch ? "Ask the research agent" : "Ask the Ripple assistant"}
                </h2>
              </div>
            </div>

            {/* Header action row: History + New question */}
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => (historyOpen ? setHistoryOpen(false) : openHistory())}
                className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                aria-expanded={historyOpen}
                aria-label="Toggle ask history"
              >
                <History className="h-3.5 w-3.5" />
                History
                <ChevronDown
                  className={`h-3 w-3 transition-transform ${historyOpen ? "rotate-180" : ""}`}
                />
              </button>

              {turns.length > 0 && !loading && (
                <button
                  type="button"
                  onClick={startNewChat}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  New question
                </button>
              )}
            </div>
          </div>

          {/* History drawer */}
          <AnimatePresence initial={false}>
            {historyOpen && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ type: "spring", stiffness: 300, damping: 32 }}
                className="mt-4 overflow-hidden"
              >
                <div className="rounded-xl border border-themed surface-secondary">
                  {/* Drawer header */}
                  <div className="flex items-center justify-between border-b border-themed px-4 py-2.5">
                    <span className="text-xs font-semibold uppercase tracking-wider text-themed-muted">
                      Past questions
                    </span>
                    <button
                      type="button"
                      onClick={() => setHistoryOpen(false)}
                      className="flex h-5 w-5 items-center justify-center rounded text-themed-dim hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                      aria-label="Close history"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Drawer body */}
                  <div className="max-h-64 overflow-y-auto">
                    {historyLoading && historyItems.length === 0 && (
                      <div className="flex items-center justify-center gap-2 py-6 text-sm text-themed-muted">
                        <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
                        Loading history…
                      </div>
                    )}

                    {!historyLoading && historyItems.length === 0 && !historyError && (
                      <p className="py-6 text-center text-sm text-themed-dim">
                        No past questions yet.
                      </p>
                    )}

                    {historyError && (
                      <p className="py-4 text-center text-xs text-[var(--color-danger)]">
                        {historyError}
                      </p>
                    )}

                    {historyItems.map((item) => (
                      <div
                        key={item.id}
                        className="group flex items-start gap-2 border-b border-themed/50 px-4 py-2.5 last:border-b-0"
                      >
                        <button
                          type="button"
                          onClick={() => loadHistoryEntry(item)}
                          className="flex-1 text-left text-sm text-themed hover:text-[var(--color-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] rounded"
                        >
                          <span className="line-clamp-2 leading-snug">
                            {item.question}
                          </span>
                          <span className="mt-0.5 block text-[11px] text-themed-dim">
                            {relativeTime(item.createdAt)}
                            {item.status === "pending" && (
                              <span className="ml-1.5 rounded-full bg-[color-mix(in_srgb,var(--color-warning)_14%,transparent)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-warning)]">
                                pending
                              </span>
                            )}
                            {item.status === "failed" && (
                              <span className="ml-1.5 rounded-full bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--color-danger)]">
                                failed
                              </span>
                            )}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteHistoryItem(item.id)}
                          // opacity-60 rather than opacity-0: a hover-only
                          // affordance is unreachable on touch, where there
                          // is no hover state to reveal it.
                          className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded text-themed-dim opacity-60 transition-opacity hover:text-[var(--color-danger)] group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                          aria-label={`Delete question: ${item.question}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}

                    {/* Load more */}
                    {historyNextCursor && (
                      <div className="border-t border-themed px-4 py-2">
                        <button
                          type="button"
                          onClick={() => loadHistoryPage(historyNextCursor)}
                          disabled={historyLoading}
                          className="w-full rounded-lg py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                        >
                          {historyLoading ? (
                            <span className="flex items-center justify-center gap-1.5">
                              <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
                              Loading…
                            </span>
                          ) : (
                            "Load more"
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Conversation — only takes vertical space once a chat starts. */}
          <AnimatePresence initial={false}>
            {hasConversation && (
              <motion.div
                ref={scrollRef}
                aria-live="polite"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ type: "spring", stiffness: 300, damping: 32 }}
                className="mt-5 max-h-[520px] space-y-4 overflow-y-auto"
              >
                {turns.map((turn, i) => (
                  <motion.div
                    key={i}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ type: "spring", stiffness: 260, damping: 24 }}
                    className={
                      turn.role === "user"
                        ? "flex justify-end"
                        : "flex justify-start"
                    }
                  >
                    <div
                      className={
                        turn.role === "user"
                          ? "max-w-[80%] rounded-2xl rounded-br-sm bg-[var(--color-primary)] px-4 py-2.5 text-sm text-[var(--color-primary-foreground)]"
                          : "w-full min-w-0 max-w-[95%] space-y-3"
                      }
                    >
                      {turn.role === "user" ? (
                        <p>{turn.text}</p>
                      ) : turn.failed ? (
                        <AskFailureNotice text={turn.text} />
                      ) : (
                        <>
                          <AnswerWithCitations
                            text={turn.text}
                            citations={turn.citations ?? []}
                          />
                          {turn.proposalId && (
                            <AskProposalCard
                              proposalId={turn.proposalId}
                              campaignNames={campaignNames}
                            />
                          )}
                          {turn.helpRouted &&
                            turn.sourceQuestion &&
                            canResearch &&
                            !busy &&
                            turn.text.length > 0 && (
                              <AskEscalateButton
                                onEscalate={() =>
                                  void submitResearch(turn.sourceQuestion!)
                                }
                              />
                            )}
                        </>
                      )}
                    </div>
                  </motion.div>
                ))}

                {loading && (
                  <div className="space-y-3">
                    <AskWaitingBubble
                      elapsedMs={elapsedMs}
                      linkOnly={linkOnlyWait}
                    />
                    {/* Retrieval already finished synchronously inside the
                        POST, so these are available immediately — showing
                        them is the route's documented contract, and it gives
                        a multi-minute wait something real to read. */}
                    <SourcesRail citations={pendingCitations} />
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>

          {/* Composer */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit(input);
            }}
            className="mt-5"
          >
            <div className="flex items-center gap-2 rounded-xl border border-themed surface-secondary px-2.5 py-2 transition-shadow focus-within:ring-2 focus-within:ring-[var(--color-primary)]">
              <Sparkles className="ml-1 h-4 w-4 shrink-0 text-themed-dim" aria-hidden />
              <label htmlFor="ask-input" className="sr-only">
                Ask a question about UGC trends
              </label>
              <input
                id="ask-input"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onFocus={expandToFullPage}
                placeholder="Ask anything, or paste a TikTok or Instagram link for its script…"
                // NOT disabled while an answer is in flight — a wait can run
                // 18 minutes and there is no reason the next question can't be
                // drafted meanwhile. The send button still holds (and submit()
                // early-returns on `loading`), so a second billed ask can't be
                // fired by accident.
                className="flex-1 bg-transparent px-1 py-1.5 text-sm text-themed outline-none placeholder:text-themed-dim"
              />
              <button
                type="submit"
                disabled={busy || !input.trim()}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--color-primary)] text-[var(--color-primary-foreground)] transition-all hover:opacity-90 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
                aria-label="Send question"
              >
                {busy ? (
                  <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
                ) : (
                  <Send className="h-4 w-4" />
                )}
              </button>
            </div>

            {error && (
              <p className="mt-2 text-xs text-[var(--color-danger)]" role="alert">
                {error}
              </p>
            )}

            {notice && (
              <p className="mt-2 text-xs leading-relaxed text-themed-muted" role="status">
                {notice}
              </p>
            )}

            {/* Suggestion starters — shown until the first question. Same
                block as the takeover renders, so the inline console teaches
                the same capabilities. */}
            {!hasConversation && canResearch && (
              <div className="mt-3">
                <AskStarters
                  actions={actionSuggestions}
                  questions={suggestions}
                  onSelect={submit}
                />
              </div>
            )}
          </form>
        </div>
      </div>
        </>
      )}

      <AskPanelFullPage
        open={expanded}
        onClose={() => (takeover ? takeover.onClose() : setSelfExpanded(false))}
        turns={turns}
        loading={loading}
        error={error}
        notice={notice}
        elapsedMs={elapsedMs}
        pendingCitations={pendingCitations}
        linkOnlyWait={linkOnlyWait}
        input={input}
        suggestions={suggestions}
        actionSuggestions={actionSuggestions}
        campaignNames={campaignNames}
        access={access}
        busy={busy}
        canEscalate={canResearch && !busy}
        onEscalate={(q) => void submitResearch(q)}
        onInputChange={setInput}
        onSubmit={submit}
        onNewChat={startNewChat}
        onOpenFeedback={onOpenFeedback}
        historyItems={historyItems}
        historyLoading={historyLoading}
        historyError={historyError}
        historyNextCursor={historyNextCursor}
        activeThreadId={activeThreadId}
        onSelectHistoryItem={loadHistoryEntry}
        onDeleteHistoryItem={deleteHistoryItem}
        onLoadMoreHistory={() => loadHistoryPage(historyNextCursor ?? undefined)}
      />
    </section>
  );
}
