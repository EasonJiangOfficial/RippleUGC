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
  AskSuggestionChip,
  AskWaitingBubble,
  SourcesRail,
  relativeTime,
  type ChatTurn,
  type HistoryItem,
} from "./ask-shared";
import { AskProposalCard } from "./AskProposalCard";
import { RippleMark } from "@/components/agent/RippleMark";
import { AgentTemplatePicker } from "@/components/agent/AgentTemplatePicker";
import { PlanRefusalNotice } from "@/components/plan/PlanRefusalNotice";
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
   * The creator's REAL campaign and niche names, fetched once by AskPanel for
   * the suggestion chips and reused here for the template picker's scope dial.
   * Passed down rather than re-fetched, for the same reason the chips are:
   * one fetcher, one fallback moment, no chance of the two rows disagreeing.
   */
  templateCampaigns: readonly { name: string }[];
  templateNiches: readonly { name: string }[];
  /**
   * `campaignId -> name`, for the confirm card's blast-radius header. Same
   * fetch-once-pass-down rule as `templateCampaigns` above: the card must NAME
   * the campaign before the click, and the proposal blob carries only its id.
   * Optional so the two review harnesses render unchanged.
   */
  campaignNames?: Readonly<Record<string, string>>;
  /**
   * Which of the three tiers this creator is on. Drives every difference
   * between the full Ripple agent and the limited one — and the limited one is
   * GREYED WITH A REASON, never hidden.
   */
  access: RippleAgentAccess;
  /**
   * A call is in flight down EITHER path. Distinct from `loading`, which is
   * the research wait specifically (it drives the multi-minute wait bubble and
   * its clock). A one-second help stream must hold the send button without
   * claiming "deep research can take several minutes".
   */
  busy: boolean;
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
 * The one place the three access levels are named to the user. Deliberately in
 * the same register as `PlanRefusalNotice` (a 7px SQUARE dot plus a micro mono
 * caps label, never a filled pill) so the agent does not invent a fourth
 * status vocabulary — see that component's docblock.
 *
 * NEVER COLOUR ALONE: the hue changes AND the word next to it changes, so the
 * difference between the full agent and the limited one survives greyscale, a
 * screen reader, and a colour-blind creator.
 *
 * It is non-interactive on purpose. `uppercase` on an interactive control is
 * banned by `__tests__/design/typography-hierarchy.test.ts`, and correctly so.
 */
function RippleAgentTierMark({ access }: { access: RippleAgentAccess }) {
  const full = access === "full";
  const label =
    access === "full"
      ? "Ripple agent"
      : access === "limited"
        ? "Ripple agent, limited"
        : "Help agent";
  const hue = full ? "var(--color-primary)" : "var(--color-warning)";
  return (
    <span
      data-testid="ripple-agent-tier"
      className="inline-flex items-center gap-1.5 font-mono text-micro uppercase"
      style={{ color: hue }}
    >
      <span
        aria-hidden="true"
        className="h-[7px] w-[7px] shrink-0"
        style={{ backgroundColor: hue }}
      />
      {label}
    </span>
  );
}

/**
 * What this agent can do, in three lines, in the empty state.
 *
 * The pills are the main answer to "the user should know what the agent is
 * capable of" (owner). This is the quiet second answer, and it exists because
 * the two PATHS are otherwise invisible: a creator has no way to guess that
 * "how do I connect TikTok?" comes back in a second while "what is working in
 * my niche?" takes minutes, and that difference is the whole architecture.
 *
 * The third line changes by tier rather than disappearing, so a LITE creator
 * reads what the fuller agent adds instead of never learning it exists.
 */
function RippleAgentCapabilities({ access }: { access: RippleAgentAccess }) {
  const lines =
    access === "full"
      ? [
          "How Ripple works, answered right away.",
          "What is working in your niches, with real cited videos and their scripts.",
          "Batch requests, like finding this week's viral videos for a campaign.",
        ]
      : access === "limited"
        ? [
            "How Ripple works, answered right away.",
            "What is working in your niches, with real cited videos.",
            "Video scripts and batch requests are on Pro and Max.",
          ]
        : [
            "How Ripple works, answered right away.",
            "Setup, billing, scheduling, and troubleshooting.",
            "Niche research with cited videos starts on Lite.",
          ];
  return (
    <ul className="mt-4 space-y-1.5 text-left text-xs leading-relaxed text-themed-muted">
      {lines.map((line) => (
        <li key={line} className="flex items-start gap-2">
          <span
            aria-hidden="true"
            className="mt-[6px] h-[5px] w-[5px] shrink-0 bg-[color-mix(in_srgb,var(--color-primary)_55%,transparent)]"
          />
          <span>{line}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The way out of a tier limit. `null` for the full agent — a creator who is
 * not being refused anything must not be sold to.
 */
function RippleAgentUpgradeNotice({ access }: { access: RippleAgentAccess }) {
  if (access === "full") return null;
  if (access === "limited") {
    return (
      <PlanRefusalNotice
        testId="ripple-agent-upgrade"
        label="Pro feature"
        title="The full Ripple agent is on Pro and Max"
        detail="Your plan researches the inspiration library and cites what it finds, with a shorter result list. Pro and Max add video scripts and let the agent act on what it finds."
        action={{ href: "/pricing", label: "Upgrade to Pro" }}
        className="mb-3"
      />
    );
  }
  return (
    <PlanRefusalNotice
      testId="ripple-agent-upgrade"
      label="Plan required"
      title="Trend research is part of every paid plan"
      detail="Asking how Ripple works is free on any plan. Researching your niches, with cited videos, starts on Lite."
      action={{ href: "/pricing", label: "See plans" }}
      className="mb-3"
    />
  );
}

/**
 * Full-page chat takeover for the RIPPLE AGENT — one bot to the user, two
 * paths underneath (see lib/agent/ripple-agent-route.ts). Triggered by the
 * global Ripple-mark trigger (components/help/HelpWidget.tsx) or by focusing
 * the inline console's composer on the inspiration page (see
 * AskPanel.expandToFullPage). ChatGPT/Claude style: a left sidebar of past
 * threads, a centered conversation column, and a composer docked to the
 * bottom. Reuses AnswerWithCitations verbatim from AskPanel so the grounded
 * answer + Sources carousel render identically to the inline console — this
 * file owns layout only, never the citation logic.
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
  templateCampaigns,
  templateNiches,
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
            } fixed inset-y-0 left-0 z-[102] w-72 flex-col border-r border-themed surface-card lg:static lg:z-auto lg:flex lg:w-72 lg:shrink-0`}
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
                className="flex w-full items-center gap-2 rounded-lg border border-themed px-3 py-2 text-sm font-medium text-themed transition-colors hover:bg-themed-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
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
                  Research threads are saved here on paid plans.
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

            {/* ⚠️ THE FEEDBACK DOOR. components/help/FeedbackForm.tsx used to be
                reachable ONLY from the old help popover's second tab, which this
                takeover replaces. Removing that popover without re-homing this
                button would have made bug reporting unreachable from the entire
                product with no error, no failing test and no grep hit. The
                owner's chosen home is the support page; this keeps a door here
                too, because the moment someone wants to report something is the
                moment they are already talking to the agent. */}
            {onOpenFeedback && (
              <div className="border-t border-themed p-3">
                <button
                  type="button"
                  onClick={onOpenFeedback}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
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
                className="inline-flex items-center gap-1.5 rounded-lg border border-themed px-2.5 py-1.5 text-xs font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
                aria-label="Close the Ripple agent"
              >
                <X className="h-3.5 w-3.5" />
                Collapse
              </button>
            </div>

            {/* Thread */}
            <div ref={scrollRef} className="flex-1 overflow-y-auto">
              {!hasConversation ? (
                // THE EMPTY STATE IS THE REAL ESTATE. This is the one moment a
                // creator will read what the agent does, so it carries the
                // capability lines and the template picker rather than a
                // decorative icon over one sentence. It collapses on its own
                // once a conversation starts: `hasConversation` flips and the
                // whole block is replaced by the thread.
                <div className="mx-auto flex w-full max-w-2xl flex-col items-center px-4 py-8 text-center">
                  <RippleMark className="mb-3 h-10 w-10" />
                  <h2 className="text-xl font-semibold text-themed">
                    Ask the{" "}
                    <span className="font-display italic font-normal text-[1.08em]">
                      Ripple
                    </span>{" "}
                    agent
                  </h2>
                  <p className="mt-1.5 max-w-lg text-sm text-themed-muted">
                    Product questions come back straight away. Research goes and
                    reads your niches first.
                  </p>
                  <RippleAgentCapabilities access={access} />

                  {/* The way out of a tier limit, directly above the greyed
                      commands it explains rather than docked away from them. */}
                  <div className="mt-4 w-full text-left">
                    <RippleAgentUpgradeNotice access={access} />
                  </div>

                  <div className="mt-1 w-full">
                    <AgentTemplatePicker
                      access={access}
                      campaigns={templateCampaigns}
                      niches={templateNiches}
                      onUseTemplate={(sentence) => {
                        onInputChange(sentence);
                        composerRef.current?.focus();
                      }}
                    />
                  </div>

                  {/* The contextual ask chips (campaign / niche / general).
                      They live UNDER the picker rather than in the dock: the
                      picker teaches the shape of a request, these are the
                      one-tap version of it for this particular creator. */}
                  <div className="mt-3 flex flex-wrap justify-center gap-2">
                    {suggestions.map((s) => (
                      <AskSuggestionChip key={s} question={s} onSelect={onSubmit} />
                    ))}
                  </div>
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
                            {/* THE CONFIRM CARD — see AskPanel's twin of this
                                block. Same component, same props, so the inline
                                console and the takeover cannot disagree about
                                what a confirmation looks like. */}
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
                {/* ⚠️ THE DOCK IS THE COMPOSER, AND ALMOST NOTHING ELSE.
                    The chips row and the upgrade notice used to live here too,
                    and together they ate roughly half of a 1440x900 viewport:
                    measured on the empty state, the command picker was clipped
                    to its first row and the LIMITED variant showed only the top
                    edge of one box. The picker is the thing that teaches what
                    the agent does, so it gets the room. Both moved INTO the
                    empty state, which scrolls; the notice stays docked only
                    once a conversation has started and the empty state is gone.
                    Never rendered for the full agent: a creator who is not
                    being refused anything must not be sold to. */}
                {hasConversation && <RippleAgentUpgradeNotice access={access} />}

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
                    // The paste-a-link clause is dropped below the full agent:
                    // that path genuinely does not run there (the ask route
                    // drops the links), so offering it would be the composer
                    // promising something the server will not do.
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
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--color-primary)] text-[var(--color-primary-foreground)] transition-all hover:opacity-90 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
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
