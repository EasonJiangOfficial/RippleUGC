"use client";

import {
  useState,
  useRef,
  useEffect,
  Fragment,
  useCallback,
  Children,
  isValidElement,
  cloneElement,
} from "react";
import type { ReactNode } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Sparkles,
  Send,
  Loader2,
  ArrowUpRight,
  RotateCcw,
  History,
  Trash2,
  X,
  ChevronDown,
  Copy,
  Check,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import { CitationCard } from "./CitationCard";
import { AskPanelFullPage } from "./AskPanelFullPage";
import type { AskCitation } from "@/lib/inspiration/ask";
// Imported from the leaf module (not "@/lib/inspiration/ask", which pulls in
// "@/lib/prisma") so this client component doesn't ship Prisma to the
// browser. See lib/inspiration/ask-citations.ts.
import { sanitizeAskCitations } from "@/lib/inspiration/ask-citations";

// Exported so AskPanelFullPage (the ChatGPT/Claude-style takeover rendered
// when the console expands) can share these shapes and constants verbatim
// instead of redeclaring or forking them.
export interface ChatTurn {
  role: "user" | "assistant";
  text: string;
  citations?: AskCitation[];
}

/** A single past ask as returned by GET /api/inspiration/ask. */
export interface HistoryItem {
  id: string;
  question: string;
  answer: string | null;
  status: "pending" | "done" | "failed";
  createdAt: string;
}

interface HistoryListResponse {
  items: HistoryItem[];
  nextCursor: string | null;
}

export const SUGGESTIONS = [
  "What hooks are working best right now?",
  "Show me trending product unboxing videos",
  "What formats are rising this week?",
];

/** How often the client polls the async Ask query for its answer. */
const POLL_INTERVAL_MS = 1500;
/** Stop polling after this long — the worker should be well done by then. */
const POLL_TIMEOUT_MS = 3 * 60 * 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
}

/** Shape of GET /api/inspiration/ask/[id] — the poll route, also used to
 *  fetch a single history entry's citations on demand (see
 *  `loadHistoryEntry`). */
interface AskEntryResponse extends AskPollResponse {
  question: string;
  createdAt: string;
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
 * Ask panel — the hero of the Inspiration page. A RAG research console: ask a
 * question, the agent answers grounded in real trending videos, creators, and
 * formats and cites them.
 *
 * The Ask agent runs the Claude Code CLI on the Railway worker (it can't run in
 * a Vercel function), so the flow is async: POST /api/inspiration/ask kicks off
 * a query, then the client polls GET /api/inspiration/ask/[id] until ready.
 *
 * History: a collapsible drawer lists the user's past questions fetched from
 * GET /api/inspiration/ask. Clicking a past item loads it back into the panel.
 * Each item has a trash affordance that calls DELETE /api/inspiration/ask/[id]
 * with optimistic removal.
 */
export function AskPanel() {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const hasConversation = turns.length > 0 || loading;
  // Guards the async citations fetch in `loadHistoryEntry` against a stale
  // response landing after the user has already opened a different entry or
  // started a new question — only the most recent request's result applies.
  const historyEntryRequestRef = useRef(0);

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
  const [expanded, setExpanded] = useState(false);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [turns, loading]);

  /** Fetch the first page of history when the drawer opens. */
  async function openHistory() {
    setHistoryOpen(true);
    if (historyItems.length > 0) return; // already loaded
    await loadHistoryPage();
  }

  /** Reset to a blank conversation — shared by the inline "New question"
   *  button and the full-page sidebar's "New chat" button. */
  function startNewChat() {
    setTurns([]);
    setError(null);
    setActiveThreadId(null);
  }

  /** Focusing the composer expands into full-page mode. Lazily loads the
   *  first page of history (same guard as `openHistory`) so the sidebar
   *  isn't empty on first expand. */
  function expandToFullPage() {
    setExpanded(true);
    if (historyItems.length === 0 && !historyLoading) {
      loadHistoryPage();
    }
  }

  async function loadHistoryPage(cursor?: string) {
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
    } catch (err) {
      setHistoryError(err instanceof Error ? err.message : "Failed to load history.");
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
    setActiveThreadId(item.id);
    const assistantText = item.answer ?? "";
    setTurns([
      { role: "user", text: item.question },
      { role: "assistant", text: assistantText, citations: [] },
    ]);

    if (!item.answer) return; // pending/failed rows have nothing to cite yet.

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

  /** Poll the Ask query until it resolves to `done`/`failed` or times out. */
  async function pollForAnswer(id: string): Promise<AskPollResponse> {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await sleep(POLL_INTERVAL_MS);
      const res = await fetch(`/api/inspiration/ask/${id}`);
      const data = (await res.json()) as AskPollResponse & { error?: string };
      if (!res.ok) {
        throw new Error(data?.error ?? "The assistant could not respond.");
      }
      if (data.status === "done" || data.status === "failed") {
        return data;
      }
    }
    throw new Error("The assistant took too long to respond. Please try again.");
  }

  async function submit(question: string) {
    const trimmed = question.trim();
    if (!trimmed || loading) return;

    // Invalidate any in-flight loadHistoryEntry citations fetch — a new
    // conversation is starting, so a stale response must not patch turns[1].
    historyEntryRequestRef.current++;
    setError(null);
    setInput("");
    setTurns((prev) => [...prev, { role: "user", text: trimmed }]);
    setLoading(true);

    try {
      // 1. Kick off the async query.
      const startRes = await fetch("/api/inspiration/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: trimmed }),
      });
      const start = (await startRes.json()) as AskStartResponse & {
        error?: string;
      };
      if (!startRes.ok) {
        throw new Error(start?.error ?? "The assistant could not respond.");
      }
      setActiveThreadId(start.id);

      // 2. Poll for the grounded answer (unless it resolved synchronously).
      const result =
        start.status === "done"
          ? await fetch(`/api/inspiration/ask/${start.id}`).then(
              (r) => r.json() as Promise<AskPollResponse>,
            )
          : await pollForAnswer(start.id);

      // Prefer the citations returned inline by the POST response; fall back
      // to the poll response's persisted citations if those are empty (e.g. a
      // future response shape omits them, or in-memory state was lost) — the
      // [id] route now persists + re-serves the same citations either way.
      const citations = start.citations?.length
        ? start.citations
        : sanitizeAskCitations(result.citations);

      setTurns((prev) => [
        ...prev,
        {
          role: "assistant",
          text: result.answer ?? "",
          citations,
        },
      ]);

      // Prepend the new entry to the history list (if already loaded) so the
      // drawer reflects it without a full refetch.
      setHistoryItems((prev) =>
        prev.length > 0
          ? [
              {
                id: start.id,
                question: trimmed,
                answer: result.answer,
                status: result.status,
                createdAt: new Date().toISOString(),
              },
              ...prev,
            ]
          : prev,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section aria-labelledby="ask-heading">
      {/* Inline console — hidden (not unmounted-from-DOM via early return,
          just not rendered) while the full-page takeover is open, so there
          is exactly one composer/history UI live at a time. Collapsing
          re-renders this exact tree from the same shared state, which is
          how "restores inline state exactly as it was" falls out for free. */}
      {!expanded && (
        <>
      {/* Hero console — accent-edged surface that sets it apart from the
          standard content sections below. */}
      <div className="relative overflow-hidden rounded-2xl border border-themed surface-card">
        {/* Soft top accent wash */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-blue-500/[0.07] to-transparent"
        />

        <div className="relative p-6 sm:p-7">
          {/* Header */}
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-500/10">
                <Sparkles
                  className="h-5 w-5 text-blue-600 dark:text-blue-400"
                  aria-hidden
                />
              </span>
              <div className="space-y-1">
                <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-blue-600 dark:text-blue-400">
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-blue-500"
                    aria-hidden
                  />
                  Research console
                </p>
                <h2
                  id="ask-heading"
                  className="text-xl font-semibold leading-tight text-themed"
                >
                  Ask the{" "}
                  <span className="font-display italic font-normal text-[1.08em]">
                    research
                  </span>{" "}
                  agent
                </h2>
                <p className="max-w-xl text-sm leading-relaxed text-themed-muted">
                  Every answer is grounded in real trending videos, creators,
                  and formats from your niches, with sources you can open.
                </p>
              </div>
            </div>

            {/* Header action row: History + New question */}
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => (historyOpen ? setHistoryOpen(false) : openHistory())}
                className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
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
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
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
                      className="flex h-5 w-5 items-center justify-center rounded text-themed-dim hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
                      aria-label="Close history"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Drawer body */}
                  <div className="max-h-64 overflow-y-auto">
                    {historyLoading && historyItems.length === 0 && (
                      <div className="flex items-center justify-center gap-2 py-6 text-sm text-themed-muted">
                        <Loader2 className="h-4 w-4 animate-spin" />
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
                          className="flex-1 text-left text-sm text-themed hover:text-blue-600 dark:hover:text-blue-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 rounded"
                        >
                          <span className="line-clamp-2 leading-snug">
                            {item.question}
                          </span>
                          <span className="mt-0.5 block text-[11px] text-themed-dim">
                            {relativeTime(item.createdAt)}
                            {item.status === "pending" && (
                              <span className="ml-1.5 rounded-full bg-yellow-500/15 px-1.5 py-0.5 text-[10px] font-medium text-yellow-600 dark:text-yellow-400">
                                pending
                              </span>
                            )}
                            {item.status === "failed" && (
                              <span className="ml-1.5 rounded-full bg-red-500/15 px-1.5 py-0.5 text-[10px] font-medium text-red-600 dark:text-red-400">
                                failed
                              </span>
                            )}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteHistoryItem(item.id)}
                          className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded text-themed-dim opacity-0 transition-opacity hover:text-[var(--color-danger)] group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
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
                          className="w-full rounded-lg py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
                        >
                          {historyLoading ? (
                            <span className="flex items-center justify-center gap-1.5">
                              <Loader2 className="h-3 w-3 animate-spin" />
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
                          : "w-full max-w-[95%] space-y-3"
                      }
                    >
                      {turn.role === "user" ? (
                        <p>{turn.text}</p>
                      ) : (
                        <AnswerWithCitations
                          text={turn.text}
                          citations={turn.citations ?? []}
                        />
                      )}
                    </div>
                  </motion.div>
                ))}

                {loading && (
                  <div className="flex justify-start">
                    <div className="flex items-center gap-2 rounded-2xl rounded-bl-sm surface-secondary px-4 py-3">
                      <Loader2 className="h-4 w-4 animate-spin text-blue-500" />
                      <span className="text-sm text-themed-muted">
                        Searching the trend index…
                      </span>
                    </div>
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
            <div className="flex items-center gap-2 rounded-xl border border-themed surface-secondary px-2.5 py-2 transition-shadow focus-within:ring-2 focus-within:ring-blue-600/50">
              <Sparkles className="ml-1 h-4 w-4 shrink-0 text-themed-dim" aria-hidden />
              <label htmlFor="ask-input" className="sr-only">
                Ask a question about UGC trends
              </label>
              <input
                id="ask-input"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onFocus={expandToFullPage}
                placeholder="Ask about hooks, formats, creators, or what's trending…"
                disabled={loading}
                className="flex-1 bg-transparent px-1 py-1.5 text-sm text-themed outline-none placeholder:text-themed-dim disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={loading || !input.trim()}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--color-primary)] text-[var(--color-primary-foreground)] transition-all hover:opacity-90 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
                aria-label="Send question"
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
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

            {/* Suggestion starters — shown until the first question. */}
            {!hasConversation && (
              <div className="mt-3 flex flex-wrap gap-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => submit(s)}
                    className="group inline-flex items-center gap-1.5 rounded-full border border-themed px-3 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
                  >
                    {s}
                    <ArrowUpRight className="h-3 w-3 text-themed-dim transition-colors group-hover:text-blue-500" />
                  </button>
                ))}
              </div>
            )}
          </form>
        </div>
      </div>
        </>
      )}

      <AskPanelFullPage
        open={expanded}
        onClose={() => setExpanded(false)}
        turns={turns}
        loading={loading}
        error={error}
        input={input}
        onInputChange={setInput}
        onSubmit={submit}
        onNewChat={startNewChat}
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

  // Map index → exists, used to decide which [N] markers are clickable.
  const indexSet = new Set(citations.map((c) => c.index));

  const scrollToCitation = useCallback((index: number) => {
    const el = document.getElementById(`cite-${index}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    setFlashIndex(index);
    // Clear the flash after the highlight animation completes.
    window.setTimeout(() => setFlashIndex(null), 900);
  }, []);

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
      {citations.length > 0 && (
        <div>
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-themed-dim">
            Sources
          </p>
          {/* items-start: cards size to their own content instead of the
              flex row's default stretch, which used to force a short
              format/creator card to match a tall video-thumbnail card's
              height — leaving dead space below its content. */}
          <div className="flex items-start gap-2 overflow-x-auto pb-1">
            {citations.map((c) => (
              <CitationCard
                key={`${c.kind}-${c.index}`}
                citation={c}
                flash={flashIndex === c.index}
              />
            ))}
          </div>
        </div>
      )}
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
    if (m.index > lastEnd) {
      out.push(
        <Fragment key={`${keyPrefix}-t-${key++}`}>{text.slice(lastEnd, m.index)}</Fragment>,
      );
    }
    if (indexSet.has(idx)) {
      out.push(
        <button
          key={`${keyPrefix}-c-${key++}`}
          type="button"
          onClick={() => onClick(idx)}
          className="mx-0.5 inline-flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-blue-500/15 px-1 text-[10px] font-semibold text-blue-600 transition-colors hover:bg-blue-500/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 dark:text-blue-400"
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
      className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full border border-themed surface-card px-2 py-0.5 text-[10px] font-medium text-themed-muted shadow-sm transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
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
      <blockquote className="mb-2 border-l-2 border-blue-500/40 pl-2.5 italic text-themed-muted last:mb-0 dark:border-blue-400/40">
        {wrap(children, "bq")}
      </blockquote>
    ),
    a: ({ children, href }) => (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="text-blue-600 underline underline-offset-2 hover:text-blue-500 dark:text-blue-400"
      >
        {children}
      </a>
    ),
    code: ({ className, children, ...props }) => {
      const match = /language-(\w+)/.exec(className || "");
      if (!match) {
        return (
          <code
            className="rounded bg-black/[0.06] px-1 py-0.5 font-mono text-[0.85em] text-themed dark:bg-white/[0.08]"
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
