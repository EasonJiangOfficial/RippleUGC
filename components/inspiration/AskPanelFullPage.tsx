"use client";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { motion, AnimatePresence } from "framer-motion";
import { Send, Plus, Menu, X, Trash2, MessageSquarePlus } from "lucide-react";
// Shared leaf, NOT "./AskPanel" — importing the panel back from here is what
// created the TDZ import cycle. See ./ask-shared.tsx.
import {
  AnswerWithCitations,
  AskEscalateButton,
  AskFailureNotice,
  AskStarters,
  AskWaitingBubble,
  SourcesRail,
  relativeTime,
  type AskSuggestion,
  type ChatTurn,
  type HistoryItem,
} from "./ask-shared";
// A leaf too — it imports neither panel, so the cycle guard stays green.
import { AskProposalCard } from "./AskProposalCard";
import { RippleMark } from "@/components/agent/RippleMark";
import { AgentCommandMenu } from "@/components/agent/AgentCommandMenu";
import type { RippleAgentAccess } from "@/lib/agent/ripple-agent-route";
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
  /**
   * The WRITE-shaped starters — pills that add rows to the planner, take the
   * reference off a row, or clear empty rows. Built by
   * `buildAskActionSuggestions` from the same campaigns/niches fetch as
   * `suggestions`, and handed down for the same reason: one list, computed
   * once, rendered identically by both surfaces.
   */
  actionSuggestions: AskSuggestion[];
  /**
   * `campaignId -> name`, owned by AskPanel and passed down exactly like
   * `suggestions`: one fetch, both surfaces. Feeds `AskProposalCard`'s summary
   * block so the confirm card can NAME the deal instead of showing an id.
   */
  campaignNames?: Readonly<Record<string, string>>;
  /**
   * Which of the two tiers this creator is on. Drives every difference between
   * the full Ripple agent and the help-only one — and the help-only one is
   * GREYED WITH A REASON AND A WAY OUT, never hidden.
   */
  access: RippleAgentAccess;
  /**
   * A call is in flight down EITHER path. Distinct from `loading`, which is the
   * research wait specifically (it drives the multi-minute wait bubble and its
   * clock). A one-second help stream must hold the send button without claiming
   * "deep research can take several minutes".
   */
  busy: boolean;
  /**
   * The waited-on ask is LINK-ONLY (retrieval skipped — see
   * lib/agent/ripple-agent-route.ts#referencesSpecificVideos). Owned by AskPanel and
   * passed down, exactly like `pendingCitations`: both surfaces render one
   * wait state, they never classify it twice.
   */
  linkOnlyWait?: boolean;
  /** False while a call is in flight, or when the viewer has no research tier. */
  canEscalate: boolean;
  /** Re-runs a help-routed question down the research path. */
  onEscalate: (question: string) => void;
  onInputChange: (value: string) => void;
  onSubmit: (question: string) => void;
  onNewChat: () => void;
  /**
   * Opens the feedback form. Optional: the inspiration page has no feedback
   * surface of its own, the global widget does. Absent means no entry point is
   * rendered rather than a dead button.
   */
  onOpenFeedback?: () => void;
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
 * ═══ THE TIER PLATE ════════════════════════════════════════════════════════
 * The one place the two access levels are named to the user.
 *
 * NEVER COLOUR ALONE: the hue changes AND the word next to it changes, so the
 * difference between the full agent and the help-only one survives greyscale,
 * a screen reader, and a colour-blind creator.
 *
 * Non-interactive on purpose. It is a label, not a control.
 */
function RippleAgentTierMark({ access }: { access: RippleAgentAccess }) {
  // ⚠️ 2026-08-29 — was `access === "full"`. A "limited" (LITE) creator DOES
  // reach the research agent, just with a citation cap, so calling their agent
  // the "Help agent" was the mark lying about a path they can actually use.
  const research = access !== "help";
  const hue = research ? "var(--color-primary)" : "var(--color-warning)";
  return (
    <span
      data-testid="ripple-agent-tier"
      className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em]"
      style={{ color: hue }}
    >
      <span
        aria-hidden="true"
        className="h-[7px] w-[7px] shrink-0"
        style={{ backgroundColor: hue }}
      />
      {access === "full"
        ? "Ripple agent"
        : access === "limited"
          ? "Ripple agent · Lite"
          : "Help agent"}
    </span>
  );
}

/**
 * The way out of the tier limit. `null` for the full agent — a creator who is
 * not being refused anything must not be sold to.
 *
 * ⚠️ THE TIER IT NAMES IS MAX AGAIN (2026-08-31), AND THIS TIME THE ROUTE
 * AGREES. Owner, verbatim: *"Allow the new pro plan to have the inspiration
 * page but don't allow them to have the ripple agent"*. All three Ask routes
 * call `requireResearchAgentUser()` — `RESEARCH_AGENT_PLANS` = MAX / ADMIN,
 * plus an active trial, which `effectivePlan` resolves to MAX.
 *
 * ⚠️ Read the two corrections before editing this string; the copy has been
 * wrong in BOTH directions and each time it cost a real creator:
 *  · It once said *"It says MAX, not Pro, because the ask route guards both
 *    methods with `requireMaxUser()`"*. That was false — the route admitted
 *    LITE and up — so it sold a creator three tiers past what the feature
 *    cost. Corrected 2026-08-29 to name Lite.
 *  · Naming Lite is now false in the other direction: a LITE or PRO creator
 *    reading "starts on Lite" would buy a tier that still cannot ask.
 * The rule is the same both times: name the tier the SERVER GUARD admits,
 * never the tier the copy wishes were true.
 */
function RippleAgentUpgradeNotice({ access }: { access: RippleAgentAccess }) {
  if (access === "full") return null;
  return (
    <div
      data-testid="ripple-agent-upgrade"
      className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-themed surface-secondary px-3 py-2 text-xs text-themed-muted"
    >
      <span className="font-medium text-themed">
        {access === "limited"
          ? "Researching your niches, with cited videos, is part of your plan."
          : "Asking how Ripple works is free on every plan, and so is support."}
      </span>
      <span>
        {access === "limited"
          ? "Max widens the sources on every answer and adds pasted link scripts and planner proposals."
          : "Researching your niches, with cited videos, is on Max."}
      </span>
      <a
        href="/pricing"
        className="font-medium text-[var(--color-primary)] underline underline-offset-2"
      >
        See plans
      </a>
    </div>
  );
}

/**
 * Full-page chat takeover for the RIPPLE AGENT — one bot to the user, two paths
 * underneath (see lib/agent/ripple-agent-route.ts). Triggered by the global
 * Ripple-mark trigger (components/help/HelpWidget.tsx) or by focusing the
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
/**
 * The reading column, shared by the empty state, the thread and the composer.
 *
 * 56rem / 896px, up from `max-w-3xl` (768px). The main column at 1440 is
 * ~1200px wide, so 768 left ~215px of dead margin on each side of an answer
 * area the owner read as *"a very wide empty answer area"* — while the chips
 * directly beneath it wrapped onto three rows for want of about 100px. This
 * is a REDISTRIBUTION, not a loosening: no padding, type size or gap changed
 * anywhere in this file.
 */
const COLUMN = "max-w-[56rem]";

export function AskPanelFullPage({
  open,
  onClose,
  turns,
  loading,
  error,
  notice,
  elapsedMs,
  pendingCitations,
  linkOnlyWait = false,
  input,
  suggestions,
  actionSuggestions,
  campaignNames,
  access,
  busy,
  canEscalate,
  onEscalate,
  onInputChange,
  onSubmit,
  onNewChat,
  onOpenFeedback,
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
          aria-label="Ripple agent, full page chat"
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
            } fixed inset-y-0 left-0 z-[102] w-72 flex-col border-r border-themed surface-card lg:static lg:z-auto lg:flex lg:w-60 lg:shrink-0`}
          >
            <div className="flex items-center justify-between border-b border-themed px-4 py-3.5">
              <span className="flex items-center gap-2 text-sm font-semibold text-themed">
                <RippleMark className="h-4 w-4" />
                Ripple agent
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
                className="flex w-full items-center gap-2 rounded-lg border border-themed px-3 py-2 text-sm font-medium text-themed transition-colors hover:bg-themed-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
              >
                <Plus className="h-4 w-4" />
                New chat
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-2 pb-3">
              {/* A help-only account has no research history to list, and
                  AskPanel never fetches it for them (the route would 403).
                  Saying so beats an empty "No past questions yet" that reads
                  like data loss. */}
              {access === "help" && (
                <p className="px-2 py-6 text-center text-xs leading-relaxed text-themed-dim">
                  Research threads are saved here on the Max plan.
                </p>
              )}

              {access !== "help" && historyLoading && historyItems.length === 0 && (
                <div className="flex items-center justify-center gap-2 py-6 text-sm text-themed-muted">
                  <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={16} />
                  Loading…
                </div>
              )}

              {access !== "help" &&
                !historyLoading &&
                historyItems.length === 0 &&
                !historyError && (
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
                    className={`w-full rounded-lg px-3 py-2 pr-8 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)] ${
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
                        <span className="ml-1.5 rounded-full bg-[color-mix(in_srgb,var(--color-warning)_14%,transparent)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--color-warning)]">
                          pending
                        </span>
                      )}
                      {item.status === "failed" && (
                        <span className="ml-1.5 rounded-full bg-[color-mix(in_srgb,var(--color-danger)_14%,transparent)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--color-danger)]">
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
                    className="absolute right-1.5 top-2 flex h-6 w-6 items-center justify-center rounded text-themed-dim opacity-60 transition-opacity hover:text-[var(--color-danger)] group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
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
                  className="mt-1 w-full rounded-lg py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                >
                  {historyLoading ? "Loading…" : "Load more"}
                </button>
              )}
            </div>

            {/* ⚠️ THE FEEDBACK DOOR. components/help/FeedbackForm.tsx used to be
                reachable ONLY from the old help popover's second tab, which this
                takeover replaces. Removing that popover without re-homing this
                button would have made bug reporting unreachable from the entire
                product with no error, no failing test and no grep hit. */}
            {onOpenFeedback && (
              <div className="border-t border-themed p-3">
                <button
                  type="button"
                  onClick={onOpenFeedback}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                >
                  <MessageSquarePlus className="h-4 w-4" />
                  Send feedback
                </button>
              </div>
            )}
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
              {/* The tier plate. Present on EVERY screen width, unlike the old
                  desktop-only title: which agent you are talking to is the one
                  thing a 390px viewport still has to say. */}
              <RippleAgentTierMark access={access} />
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                aria-label="Close the Ripple agent"
              >
                <X className="h-3.5 w-3.5" />
                Collapse
              </button>
            </div>

            {/* Thread */}
            <div
              ref={scrollRef}
              data-thread-scroll=""
              className="flex-1 overflow-y-auto"
            >
              {!hasConversation ? (
                /* ⛳ THE EMPTY STATE OWNS THE STARTERS NOW.
                   It used to centre four lines of copy in a ~600px void while
                   the chips fought for a strip above the composer. Same
                   density, same paddings: the block is simply where the room
                   already was. Centred as a group, capped at the same column
                   width as the conversation so the eye does not have to
                   re-find the left edge when the first answer lands. */
                <div className="flex min-h-full items-center justify-center px-4 py-8">
                  <div className={`w-full ${COLUMN} space-y-6`}>
                    <div className="text-center">
                      <RippleMark className="mx-auto mb-3 h-9 w-9 rounded-md" />
                      <h2 className="text-lg font-medium tracking-[-0.012em] text-themed">
                        Ask the Ripple agent
                      </h2>
                      <p className="mx-auto mt-1.5 max-w-xl text-sm leading-relaxed text-themed-muted">
                        {/* "limited" reaches the SAME grounded answer, capped
                            to fewer sources — but not the planner proposals,
                            which need `canPropose` (= `fullAgent`). */}
                        {access === "full"
                          ? "Ask what is working in your niches and get an answer grounded in real trending videos, creators, and formats. Or have the agent plan the rows for you."
                          : access === "limited"
                            ? "Ask what is working in your niches and get an answer grounded in real trending videos, creators, and formats."
                            : "Ask how Ripple works, how to connect an account, or how billing works, and get an answer in a second."}
                      </p>
                    </div>

                    {/* The chips are RESEARCH, and the action chips reach tools
                        that only exist on the research path, so both are
                        offered only to a creator whose questions will actually
                        run. The help-only viewer gets the commands menu, whose
                        Learn group is live for them. */}
                    {access !== "help" && (
                      <AskStarters
                        actions={actionSuggestions}
                        questions={suggestions}
                        onSelect={onSubmit}
                      />
                    )}
                  </div>
                </div>
              ) : (
                <div className={`mx-auto w-full ${COLUMN} space-y-5 px-4 py-8`}>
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
                              canEscalate &&
                              turn.text.length > 0 && (
                                <AskEscalateButton
                                  onEscalate={() => onEscalate(turn.sourceQuestion!)}
                                />
                              )}
                          </>
                        )}
                      </div>
                    </div>
                  ))}

                  {loading && (
                    <div className="space-y-3">
                      <AskWaitingBubble
                        elapsedMs={elapsedMs}
                        linkOnly={linkOnlyWait}
                      />
                      <SourcesRail citations={pendingCitations} />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Docked composer */}
            <div className="shrink-0 border-t border-themed px-4 py-3">
              <div className={`mx-auto w-full ${COLUMN}`}>
                {/* The way out of the tier limit, docked in both states. One
                    line, and never rendered for the full agent. */}
                <RippleAgentUpgradeNotice access={access} />

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    onSubmit(input);
                  }}
                  className="flex items-end gap-2 rounded-2xl border border-themed surface-secondary px-3 py-2.5 transition-shadow focus-within:ring-2 focus-within:ring-[var(--color-primary)]"
                >
                  {/* The commands, one icon wide. */}
                  <AgentCommandMenu
                    access={access}
                    onUseTemplate={(sentence) => {
                      onInputChange(sentence);
                      composerRef.current?.focus();
                    }}
                  />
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
                    // The paste-a-link clause is offered ONLY on "full".
                    // Pasted-link transcription is `fullAgent`-gated inside the
                    // ask route (`videoUrls = fullAgent ? detected.urls : []`),
                    // so a "limited" viewer's link would be silently ignored —
                    // the composer must not promise what the server drops.
                    //
                    // ⚠️ 2026-08-29 — the old comment said "the ask route is
                    // Max-gated". It is not; it admits LITE and up. The
                    // `=== "full"` here is correct for a DIFFERENT reason,
                    // which is why it did not change with the gate.
                    placeholder={
                      access === "full"
                        ? "Ask about hooks, formats, creators, or paste a TikTok or Instagram link for its script… (Shift+Enter for a new line)"
                        : "Ask about hooks, formats, creators, or how Ripple works… (Shift+Enter for a new line)"
                    }
                    // Deliberately NOT disabled during a wait — see AskPanel's
                    // composer for why. The send button still holds.
                    style={{ fieldSizing: "content" as never, maxHeight: 200 }}
                    className="flex-1 resize-none bg-transparent px-1 py-1 text-sm text-themed outline-none placeholder:text-themed-dim"
                  />
                  <button
                    type="submit"
                    disabled={busy || !input.trim()}
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--color-primary)] text-[var(--color-primary-foreground)] transition-all hover:opacity-90 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]"
                    aria-label="Send question"
                  >
                    {busy ? (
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
