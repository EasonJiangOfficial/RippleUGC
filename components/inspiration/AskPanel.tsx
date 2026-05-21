"use client";

import { useState, useRef, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Sparkles,
  Send,
  Loader2,
  ExternalLink,
  ArrowUpRight,
  RotateCcw,
} from "lucide-react";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import { Instagram } from "lucide-react";

interface Citation {
  index: number;
  trendVideoId: string;
  postUrl: string;
  platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
  creatorHandle: string;
  hook: string | null;
  format: string | null;
}

interface ChatTurn {
  role: "user" | "assistant";
  text: string;
  citations?: Citation[];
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
  citations: Citation[];
}

interface AskPollResponse {
  id: string;
  status: "pending" | "done" | "failed";
  answer: string | null;
}

/**
 * Ask panel — the hero of the Inspiration page. A RAG research console: ask a
 * question, the agent answers grounded in real trending videos and cites them.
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
                  Every answer is grounded in real trending videos from your
                  niches — with sources you can open.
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
                className="mt-5 max-h-[420px] space-y-4 overflow-y-auto"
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
                          : "max-w-[90%] space-y-3"
                      }
                    >
                      <p
                        className={
                          turn.role === "user"
                            ? ""
                            : "whitespace-pre-line rounded-2xl rounded-bl-sm surface-secondary px-4 py-2.5 text-sm text-themed"
                        }
                      >
                        {turn.text}
                      </p>
                      {turn.role === "assistant" &&
                        turn.citations &&
                        turn.citations.length > 0 && (
                          <CitationList citations={turn.citations} />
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
                placeholder="Ask about hooks, formats, or what's trending…"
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

/** The numbered list of cited videos under an assistant answer. */
function CitationList({ citations }: { citations: Citation[] }) {
  return (
    <div className="space-y-1.5">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-themed-dim">
        Sources
      </p>
      {citations.map((c) => (
        <a
          key={c.trendVideoId}
          href={c.postUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="group flex items-center gap-2 rounded-lg surface-secondary px-3 py-2 text-xs text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/60"
        >
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-blue-500/15 text-[10px] font-semibold text-blue-600 dark:text-blue-400">
            {c.index}
          </span>
          {c.platform === "TIKTOK" ? (
            <TikTokIcon className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <Instagram className="h-3.5 w-3.5 shrink-0" />
          )}
          <span className="flex-1 truncate">
            @{c.creatorHandle}
            {c.hook ? ` — ${c.hook}` : ""}
          </span>
          <ExternalLink className="h-3 w-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-60" />
        </a>
      ))}
    </div>
  );
}
