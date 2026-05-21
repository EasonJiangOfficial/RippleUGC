"use client";

import { useState, useRef, useEffect } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Sparkles,
  Send,
  Loader2,
  ExternalLink,
  MessageSquare,
} from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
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
 * Ask panel — a LightReel-style RAG chat box. The Ask agent runs the Claude
 * Code CLI on the Railway worker (it can't run in a Vercel function), so the
 * flow is async: POST /api/inspiration/ask kicks off a query, then the client
 * polls GET /api/inspiration/ask/[id] until the grounded answer is ready.
 */
export function AskPanel() {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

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
    <section className="space-y-4">
      <div className="flex items-center gap-2">
        <Sparkles className="w-5 h-5 text-amber-400" />
        <h2 className="text-xl font-semibold text-themed">Ask the Research Agent</h2>
      </div>
      <p className="text-sm text-themed/60">
        Ask anything about UGC trends — the assistant answers using real
        trending videos from your niches and cites every one.
      </p>

      <GlassCard className="!p-0 overflow-hidden flex flex-col">
        {/* Conversation */}
        <div
          ref={scrollRef}
          className="max-h-[420px] min-h-[180px] overflow-y-auto p-5 space-y-4"
        >
          {turns.length === 0 && !loading ? (
            <div className="text-center py-8">
              <MessageSquare className="w-8 h-8 mx-auto mb-3 text-themed/20" />
              <p className="text-sm text-themed/50 mb-4">
                Ask a question to get research grounded in real videos.
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => submit(s)}
                    className="px-3 py-1.5 rounded-full text-xs font-medium surface-secondary text-themed/70 hover:text-themed transition-colors"
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <AnimatePresence initial={false}>
              {turns.map((turn, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ type: "spring", stiffness: 260, damping: 24 }}
                  className={
                    turn.role === "user" ? "flex justify-end" : "flex justify-start"
                  }
                >
                  <div
                    className={
                      turn.role === "user"
                        ? "max-w-[80%] rounded-2xl rounded-br-sm bg-blue-600 text-white px-4 py-2.5 text-sm"
                        : "max-w-[90%] space-y-3"
                    }
                  >
                    <p
                      className={
                        turn.role === "user"
                          ? ""
                          : "rounded-2xl rounded-bl-sm surface-secondary text-themed px-4 py-2.5 text-sm whitespace-pre-line"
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
            </AnimatePresence>
          )}

          {loading && (
            <div className="flex justify-start">
              <div className="flex items-center gap-2 rounded-2xl rounded-bl-sm surface-secondary px-4 py-3">
                <Loader2 className="w-4 h-4 animate-spin text-themed/40" />
                <span className="text-sm text-themed/50">Researching…</span>
              </div>
            </div>
          )}
        </div>

        {error && (
          <p className="px-5 pb-2 text-xs text-red-400">{error}</p>
        )}

        {/* Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(input);
          }}
          className="flex items-center gap-2 border-t border-themed p-3"
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about hooks, formats, trends…"
            disabled={loading}
            className="flex-1 bg-transparent text-sm text-themed placeholder:text-themed/40 px-2 py-1.5 outline-none disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={loading || !input.trim()}
            className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-blue-600 hover:bg-blue-700 text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            aria-label="Send question"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Send className="w-4 h-4" />
            )}
          </button>
        </form>
      </GlassCard>
    </section>
  );
}

/** The numbered list of cited videos under an assistant answer. */
function CitationList({ citations }: { citations: Citation[] }) {
  return (
    <div className="space-y-1.5">
      <p className="text-[10px] uppercase tracking-wider text-themed/40 font-medium">
        Sources
      </p>
      {citations.map((c) => (
        <a
          key={c.trendVideoId}
          href={c.postUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-2 rounded-lg surface-secondary px-3 py-2 text-xs text-themed/70 hover:text-themed transition-colors group"
        >
          <span className="flex-shrink-0 w-5 h-5 rounded-full bg-amber-400/15 text-amber-400 flex items-center justify-center text-[10px] font-semibold">
            {c.index}
          </span>
          {c.platform === "TIKTOK" ? (
            <TikTokIcon className="w-3.5 h-3.5 flex-shrink-0" />
          ) : (
            <Instagram className="w-3.5 h-3.5 flex-shrink-0" />
          )}
          <span className="truncate flex-1">
            @{c.creatorHandle}
            {c.hook ? ` — ${c.hook}` : ""}
          </span>
          <ExternalLink className="w-3 h-3 flex-shrink-0 opacity-0 group-hover:opacity-60 transition-opacity" />
        </a>
      ))}
    </div>
  );
}
