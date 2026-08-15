"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { Sparkles, Send, Plus, Menu, X, Trash2 } from "lucide-react";
// Shared leaf, NOT "./AskPanel" — importing the panel back from here is what
// created the TDZ import cycle. See ./ask-shared.tsx.
import {
  AnswerWithCitations,
  AskFailureNotice,
  AskSuggestionChip,
  AskWaitingBubble,
  SourcesRail,
  relativeTime,
  type ChatTurn,
  type HistoryItem,
} from "./ask-shared";
import type { AskCitation } from "@/lib/inspiration/ask";

export interface AskPanelFullPageProps {
  open: boolean;
  onClose: () => void;
  turns: ChatTurn[];
  loading: boolean;
  error: string | null;
  /** Non-error status copy (e.g. an ask that outran the poll deadline and is
   *  still running on the worker). Muted, never danger-toned. */
  notice: string | null;
  /** Wall-clock ms since the in-flight ask started — drives the wait clock. */
  elapsedMs: number;
  /** Citations for the in-flight ask, available from the POST response before
   *  any answer text exists. Rendered during the wait. */
  pendingCitations: AskCitation[];
  input: string;
  /** Contextual chips (campaign/niche/general mix) computed once by AskPanel
   *  via `buildAskSuggestions` and handed down here — see ./ask-shared.tsx.
   *  Both surfaces render the identical list, not independently-fetched
   *  copies. */
  suggestions: string[];
  onInputChange: (value: string) => void;
  onSubmit: (question: string) => void;
  onNewChat: () => void;
  historyItems: HistoryItem[];
  historyLoading: boolean;
  historyError: string | null;
  historyNextCursor: string | null;
  activeThreadId: string | null;
  onSelectHistoryItem: (item: HistoryItem) => void;
  onDeleteHistoryItem: (id: string) => void;
  onLoadMoreHistory: () => void;
}

/**
 * Full-page chat takeover for the research agent — triggered by focusing the
 * inline console's composer (see AskPanel.expandToFullPage). ChatGPT/Claude
 * style: a left sidebar of past threads, a centered conversation column, and
 * a composer docked to the bottom. Reuses AnswerWithCitations verbatim from
 * AskPanel so the grounded answer + Sources carousel render identically to
 * the inline console — this file owns layout only, never the citation logic.
 *
 * Portaled to document.body — AppLayout's `<main className="relative z-10">`
 * (and WorkspaceSidebar's `relative z-20`) create stacking contexts that
 * would trap a plain `fixed inset-0` below the app chrome. Same pattern as
 * components/ui/Modal.tsx and components/ui/SlideoutPanel.tsx. `z-[100]` sits
 * above both existing slideout layers (SLIDEOUT_LAYER_ELEVATED tops out at
 * z-[111]) is intentionally NOT assumed — this is a full takeover, not a
 * panel meant to stack under/over another overlay, so it uses the same base
 * layer other full-screen surfaces in this app use.
 */
export function AskPanelFullPage({
  open,
  onClose,
  turns,
  loading,
  error,
  notice,
  elapsedMs,
  pendingCitations,
  input,
  suggestions,
  onInputChange,
  onSubmit,
  onNewChat,
  historyItems,
  historyLoading,
  historyError,
  historyNextCursor,
  activeThreadId,
  onSelectHistoryItem,
  onDeleteHistoryItem,
  onLoadMoreHistory,
}: AskPanelFullPageProps) {
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const hasConversation = turns.length > 0 || loading;

  useEffect(() => setPortalTarget(document.body), []);

  // Lock body scroll + close on Escape while open — same pattern as
  // components/ui/Modal.tsx.
  useEffect(() => {
    if (!open) return;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = "unset";
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  // Autofocus the composer as soon as the overlay opens.
  useEffect(() => {
    if (open) composerRef.current?.focus();
  }, [open]);

  // Reset the mobile sidebar drawer whenever the overlay closes, so the next
  // time it opens it starts collapsed (its default at desktop widths too).
  useEffect(() => {
    if (!open) setMobileSidebarOpen(false);
  }, [open]);

  // Scroll thread to bottom on new turns.
  useEffect(() => {
    if (!open) return;
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [turns, loading, open]);

  if (!portalTarget) return null;

  function handleComposerKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      onSubmit(input);
    }
  }

  const tree = (
    <AnimatePresence>
      {open && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Research agent, full page chat"
          initial={{ opacity: 0, scale: 0.98 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.98 }}
          transition={{ type: "spring", stiffness: 300, damping: 30 }}
          className="fixed inset-0 z-[100] flex bg-[var(--background)]"
        >
          {/* Mobile sidebar backdrop */}
          {mobileSidebarOpen && (
            <div
              aria-hidden
              onClick={() => setMobileSidebarOpen(false)}
              className="fixed inset-0 z-[101] bg-black/50 lg:hidden"
            />
          )}

          {/* Sidebar — past conversations */}
          <aside
            className={`${
              mobileSidebarOpen ? "flex" : "hidden"
            } fixed inset-y-0 left-0 z-[102] w-72 flex-col border-r border-themed surface-card lg:static lg:z-auto lg:flex lg:w-72 lg:shrink-0`}
          >
            <div className="flex items-center justify-between border-b border-themed px-4 py-3.5">
              <span className="flex items-center gap-2 text-sm font-semibold text-themed">
                <Sparkles
                  className="h-4 w-4 text-[var(--color-primary)]"
                  aria-hidden
                />
                Research agent
              </span>
              <button
                type="button"
                onClick={() => setMobileSidebarOpen(false)}
                className="rounded-lg p-1 text-themed-dim hover:text-themed lg:hidden"
                aria-label="Close sidebar"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-3">
              <button
                type="button"
                onClick={() => {
                  onNewChat();
                  setMobileSidebarOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-lg border border-themed px-3 py-2 text-sm font-medium text-themed transition-colors hover:bg-themed-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
              >
                <Plus className="h-4 w-4" />
                New chat
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-2 pb-3">
              {historyLoading && historyItems.length === 0 && (
                <div className="flex items-center justify-center gap-2 py-6 text-sm text-themed-muted">
                  <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
                  Loading…
                </div>
              )}

              {!historyLoading && historyItems.length === 0 && !historyError && (
                <p className="px-2 py-6 text-center text-xs text-themed-dim">
                  No past questions yet.
                </p>
              )}

              {historyError && (
                <p className="px-2 py-4 text-center text-xs text-[var(--color-danger)]">
                  {historyError}
                </p>
              )}

              {historyItems.map((item) => (
                <div key={item.id} className="group relative mb-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      onSelectHistoryItem(item);
                      setMobileSidebarOpen(false);
                    }}
                    className={`w-full rounded-lg px-3 py-2 pr-8 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)] ${
                      activeThreadId === item.id
                        ? "bg-themed-hover text-themed"
                        : "text-themed-muted hover:bg-themed-hover hover:text-themed"
                    }`}
                  >
                    <span className="line-clamp-2 leading-snug">
                      {item.question}
                    </span>
                    <span className="mt-0.5 block text-[10px] text-themed-dim">
                      {relativeTime(item.createdAt)}
                      {/* Status badges, matching the inline drawer's — the
                          sidebar showed question + time only, so a pending or
                          failed thread was indistinguishable from a finished
                          one in exactly the surface a user returns to after
                          leaving a multi-minute ask. */}
                      {item.status === "pending" && (
                        <span className="ml-1.5 rounded-full bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--color-warning)]">
                          pending
                        </span>
                      )}
                      {item.status === "failed" && (
                        <span className="ml-1.5 rounded-full bg-[color-mix(in_srgb,var(--color-danger)_15%,transparent)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--color-danger)]">
                          failed
                        </span>
                      )}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteHistoryItem(item.id)}
                    // opacity-60 rather than opacity-0: a hover-only
                    // affordance is unreachable on touch.
                    className="absolute right-1.5 top-2 flex h-6 w-6 items-center justify-center rounded text-themed-dim opacity-60 transition-opacity hover:text-[var(--color-danger)] group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
                    aria-label={`Delete question: ${item.question}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}

              {historyNextCursor && (
                <button
                  type="button"
                  onClick={onLoadMoreHistory}
                  disabled={historyLoading}
                  className="mt-1 w-full rounded-lg py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
                >
                  {historyLoading ? "Loading…" : "Load more"}
                </button>
              )}
            </div>
          </aside>

          {/* Main column */}
          <div className="flex min-w-0 flex-1 flex-col">
            {/* Top bar */}
            <div className="flex shrink-0 items-center justify-between border-b border-themed px-4 py-3">
              <button
                type="button"
                onClick={() => setMobileSidebarOpen(true)}
                className="rounded-lg p-1.5 text-themed-muted hover:text-themed lg:hidden"
                aria-label="Open chat history"
              >
                <Menu className="h-4 w-4" />
              </button>
              <span className="hidden text-xs font-semibold uppercase tracking-wider text-themed-dim lg:block">
                Ask the research agent
              </span>
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
                aria-label="Collapse research agent"
              >
                <X className="h-3.5 w-3.5" />
                Collapse
              </button>
            </div>

            {/* Thread */}
            <div ref={scrollRef} className="flex-1 overflow-y-auto">
              {!hasConversation ? (
                <div className="flex h-full flex-col items-center justify-center px-4 text-center">
                  <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)]">
                    <Sparkles className="h-6 w-6 text-[var(--color-primary)]" />
                  </span>
                  <h2 className="text-xl font-semibold text-themed">
                    Ask the{" "}
                    <span className="font-display italic font-normal text-[1.08em]">
                      research
                    </span>{" "}
                    agent
                  </h2>
                  <p className="mt-1.5 max-w-md text-sm text-themed-muted">
                    Every answer is grounded in real trending videos,
                    creators, and formats from your niches, with sources you
                    can open.
                  </p>
                </div>
              ) : (
                <div className="mx-auto w-full max-w-3xl space-y-5 px-4 py-8">
                  {turns.map((turn, i) => (
                    <div
                      key={i}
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
                        ) : turn.failed ? (
                          <AskFailureNotice text={turn.text} />
                        ) : (
                          <AnswerWithCitations
                            text={turn.text}
                            citations={turn.citations ?? []}
                          />
                        )}
                      </div>
                    </div>
                  ))}

                  {loading && (
                    <div className="space-y-3">
                      <AskWaitingBubble elapsedMs={elapsedMs} />
                      <SourcesRail citations={pendingCitations} />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Docked composer */}
            <div className="shrink-0 border-t border-themed px-4 py-4">
              <div className="mx-auto w-full max-w-3xl">
                {!hasConversation && (
                  <div className="mb-3 flex flex-wrap justify-center gap-2">
                    {suggestions.map((s) => (
                      <AskSuggestionChip key={s} question={s} onSelect={onSubmit} />
                    ))}
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    onSubmit(input);
                  }}
                  className="flex items-end gap-2 rounded-2xl border border-themed surface-secondary px-3 py-2.5 transition-shadow focus-within:ring-2 focus-within:ring-[color-mix(in_srgb,var(--color-primary)_50%,transparent)]"
                >
                  <label htmlFor="ask-input-fullpage" className="sr-only">
                    Ask a question about UGC trends
                  </label>
                  <textarea
                    id="ask-input-fullpage"
                    ref={composerRef}
                    rows={1}
                    value={input}
                    onChange={(e) => onInputChange(e.target.value)}
                    onKeyDown={handleComposerKeyDown}
                    placeholder="Ask about hooks, formats, creators, or paste a TikTok or Instagram link for its script… (Shift+Enter for a new line)"
                    // Deliberately NOT disabled during a wait — see AskPanel's
                    // composer for why. The send button still holds.
                    style={{ fieldSizing: "content" as never, maxHeight: 200 }}
                    className="flex-1 resize-none bg-transparent px-1 py-1 text-sm text-themed outline-none placeholder:text-themed-dim"
                  />
                  <button
                    type="submit"
                    disabled={loading || !input.trim()}
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--color-primary)] text-[var(--color-primary-foreground)] transition-all hover:opacity-90 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
                    aria-label="Send question"
                  >
                    {loading ? (
                      <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
                    ) : (
                      <Send className="h-4 w-4" />
                    )}
                  </button>
                </form>

                {error && (
                  <p
                    className="mt-2 text-xs text-[var(--color-danger)]"
                    role="alert"
                  >
                    {error}
                  </p>
                )}

                {notice && (
                  <p
                    className="mt-2 text-xs leading-relaxed text-themed-muted"
                    role="status"
                  >
                    {notice}
                  </p>
                )}
              </div>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  return createPortal(tree, portalTarget);
}
