"use client";

import { useState, useRef, useEffect, Fragment, useCallback } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { Sparkles, Send, Loader2, ArrowUpRight, RotateCcw } from "lucide-react";
import { CitationCard } from "./CitationCard";
import type { AskCitation } from "@/lib/inspiration/ask";

interface ChatTurn {
  role: "user" | "assistant";
  text: string;
  citations?: AskCitation[];
}

const SUGGESTIONS = [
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
}

/**
 * Ask panel — the hero of the Inspiration page. A RAG research console: ask a
 * question, the agent answers grounded in real trending videos, creators, and
 * formats and cites them.
 *
 * The Ask agent runs the Claude Code CLI on the Railway worker (it can't run in
 * a Vercel function), so the flow is async: POST /api/inspiration/ask kicks off
 * a query, then the client polls GET /api/inspiration/ask/[id] until ready.
 */
export function AskPanel() {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const hasConversation = turns.length > 0 || loading;

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [turns, loading]);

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

      // 2. Poll for the grounded answer (unless it resolved synchronously).
      const result =
        start.status === "done"
          ? await fetch(`/api/inspiration/ask/${start.id}`).then(
              (r) => r.json() as Promise<AskPollResponse>,
            )
          : await pollForAnswer(start.id);

      setTurns((prev) => [
        ...prev,
        {
          role: "assistant",
          text: result.answer ?? "",
          citations: start.citations ?? [],
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <section aria-labelledby="ask-heading">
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
                  and formats from your niches — with sources you can open.
                </p>
              </div>
            </div>
            {turns.length > 0 && !loading && (
              <button
                type="button"
                onClick={() => {
                  setTurns([]);
                  setError(null);
                }}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                New question
              </button>
            )}
          </div>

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
                          ? "max-w-[80%] rounded-2xl rounded-br-sm bg-[var(--color-primary)] px-4 py-2.5 text-sm text-white"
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
                placeholder="Ask about hooks, formats, creators, or what's trending…"
                disabled={loading}
                className="flex-1 bg-transparent px-1 py-1.5 text-sm text-themed outline-none placeholder:text-themed-dim disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={loading || !input.trim()}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--color-primary)] text-white transition-all hover:opacity-90 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)]"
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
    </section>
  );
}

/**
 * Renders the assistant answer text with inline [N] markers converted to
 * clickable mini-anchors that scroll the matching citation card into view,
 * followed by a horizontal rail of citation cards.
 */
function AnswerWithCitations({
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
      <div className="whitespace-pre-line rounded-2xl rounded-bl-sm surface-secondary px-4 py-2.5 text-sm text-themed">
        {renderInlineCitations(text, indexSet, scrollToCitation)}
      </div>
      {citations.length > 0 && (
        <div>
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-themed-dim">
            Sources
          </p>
          <div className="flex gap-2 overflow-x-auto pb-1">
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
 * Walk `text`, replacing every `[N]` that maps to a known citation with a
 * clickable mini-anchor button. Unknown indexes pass through as plain text so
 * the agent can still write `[1] [2]` literals without breaking anything.
 */
function renderInlineCitations(
  text: string,
  indexSet: Set<number>,
  onClick: (index: number) => void,
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  const regex = /\[(\d+)\]/g;
  let lastEnd = 0;
  let key = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const idx = Number(m[1]);
    if (m.index > lastEnd) {
      out.push(
        <Fragment key={`t-${key++}`}>{text.slice(lastEnd, m.index)}</Fragment>,
      );
    }
    if (indexSet.has(idx)) {
      out.push(
        <button
          key={`c-${key++}`}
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
      out.push(<Fragment key={`u-${key++}`}>{m[0]}</Fragment>);
    }
    lastEnd = regex.lastIndex;
  }
  if (lastEnd < text.length) {
    out.push(<Fragment key={`t-${key++}`}>{text.slice(lastEnd)}</Fragment>);
  }
  return out;
}
