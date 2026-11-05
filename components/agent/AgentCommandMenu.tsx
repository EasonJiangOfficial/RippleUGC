"use client";

/**
 * AgentCommandMenu — the commands, in a menu next to the composer.
 *
 * Closed it is one icon; open it is a list you scan in a second. The rules it
 * keeps from the picker it replaced:
 *
 *  · The commands themselves, and their one-line descriptions in the
 *    creator's own words.
 *  · The FIND / MAKE / LEARN grouping. Verbs, never feature names.
 *  · IT FILLS THE COMPOSER, IT DOES NOT SEND. The creator reads the sentence,
 *    edits it, then sends. That is how they learn to type their own, and it is
 *    why no item here has an "Ask" button.
 *  · GATING IS VISIBLE, NEVER HIDDEN. A command the creator's plan cannot run
 *    is greyed WITH THE REASON and a way out, never removed — a creator who
 *    never learns a capability exists never buys it.
 *
 * There is deliberately NO slash-command menu and no hook for one.
 *
 * ═══ WHAT DID NOT COME ACROSS FROM V2, AND WHY ═════════════════════════════
 *  · ⚠️ REVERSED 2026-08-29 — THE `pro: true` FLAG IS BACK, AS
 *    `FULL_ONLY_COMMAND_IDS`. This entry used to read: *"It rode on
 *    `lib/plan-entitlement.ts` and a PRO/LITE split that does not exist in this
 *    codebase (the plan enum is FREE / PRO / MAX / ADMIN) … a second, narrower
 *    flag inside it could never fire and would only be a lie waiting to be
 *    believed."* Every factual claim in that sentence was false:
 *    `lib/plan-entitlement.ts` is a real module, `LITE` is in the `Plan` enum
 *    (prisma/schema.prisma), and the ask route has a genuine two-step gate —
 *    `requireSoftwareFeatureUser()` to admit, then `isProTierFeatureEligible`
 *    for scripts, pasted links and proposals. The narrower flag fires for
 *    every paying LITE creator. Dropping it is what left three commands live
 *    for a tier the server quietly does nothing for.
 *  · The DO group used to be absent because "those sentences only mean anything
 *    against V2's propose-and-confirm planner layer, which is not on this
 *    branch". THAT STOPPED BEING TRUE. `AskProposalCard` over a proposal marker
 *    shipped in #1431 (add + attach) and the removal card ships with this
 *    change, so the DO group is restored — the sentences now reach a card the
 *    creator can press. Its wording is deliberately CONCRETE about the one
 *    thing removal can touch: empty rows the creator has not filmed.
 *  · Every credit / balance / per-message cost mention. There is no such
 *    concept here; the research path is metered by an hourly rate limit.
 */

import { useEffect, useRef, useState } from "react";
import { Search, Wand2, HelpCircle, ListPlus, Lock, Plus } from "lucide-react";
import type { RippleAgentAccess } from "@/lib/agent/ripple-agent-route";

export interface AgentCommandMenuProps {
  access: RippleAgentAccess;
  /** Writes the assembled sentence into the composer and focuses it. */
  onUseTemplate: (sentence: string) => void;
}

interface AgentCommand {
  id: string;
  label: string;
  description: string;
  sentence: string;
}

/**
 * The defaults a dial row would have held. A creator who wants 20 instead of
 * 10, or last month instead of this week, edits the sentence in the composer —
 * which is where they were going to end up anyway.
 */
const SCOPE = "in my niche";
const TIME = "this week";

/** FIND — retrieval over the trend corpus, with citations. */
const FIND_COMMANDS: readonly AgentCommand[] = [
  {
    id: "top-videos",
    label: "Top videos",
    description: "Best performers, with the numbers.",
    sentence: `Find the top 10 viral videos ${SCOPE} from ${TIME}`,
  },
  {
    id: "creator-watch",
    label: "What a creator is doing",
    description: "Their hits, and the pattern in them.",
    sentence: `Which creators are winning ${SCOPE} ${TIME}, and what do their recent hits have in common?`,
  },
  {
    id: "formats",
    label: "Formats that are working",
    description: "What is landing right now.",
    sentence: `Which formats are working ${SCOPE} ${TIME}?`,
  },
  {
    id: "scripts",
    label: "Pull the scripts",
    description: "Full scripts, not just the hooks.",
    sentence: `Pull the full scripts from the top 10 videos ${SCOPE} from ${TIME}`,
  },
];

/** MAKE — creative. Descriptions promise a rewrite or a breakdown, never evidence. */
const MAKE_COMMANDS: readonly AgentCommand[] = [
  {
    id: "script-ideas",
    label: "Script ideas",
    description: "Fresh angles from what works now.",
    sentence: `Give me script ideas ${SCOPE}, built on what is working ${TIME}`,
  },
  {
    id: "adapt-script",
    label: "Adapt a script",
    description: "A winning format, rewritten for you.",
    sentence: `Take a format that is working ${SCOPE} and adapt it into a beat by beat script for my niche`,
  },
  {
    id: "write-hooks",
    label: "Write hooks",
    description: "Openers in the style that performs.",
    sentence: `Write hooks ${SCOPE} in the style of the hooks performing ${TIME}`,
  },
  {
    id: "why-worked",
    label: "Why did this work",
    description: "What made a video land.",
    sentence: `Break down beat by beat why the top videos ${SCOPE} ${TIME} worked`,
  },
];

/**
 * DO — the two write-shaped things the agent can offer.
 *
 * ⛳ EVERY SENTENCE HERE MUST ROUTE TO RESEARCH. `classifyRippleAgentRoute`
 * sends anything without a positive research signal to the fast HELP path,
 * which has no tools and would answer a request to act with a description of
 * how to act — the exact failure this whole feature exists to close. Each
 * sentence therefore carries a corpus noun ("viral", "videos") on purpose.
 * `lib/agent/__tests__/` pins the routing; do not reword these blind.
 *
 * Neither sentence promises the act. The agent proposes, the creator presses.
 */
const DO_COMMANDS: readonly AgentCommand[] = [
  {
    id: "fill-my-week",
    label: "Fill my week",
    description: "Rows for the week, with references attached.",
    sentence: `Fill my week with planner rows built on the videos going viral ${SCOPE} ${TIME}`,
  },
  {
    id: "clear-empty-rows",
    label: "Clear the rows I will not film",
    description: "Empty, unfilmed rows only.",
    sentence:
      "Clear the empty planner rows I have not filmed, and take the reference videos off the ones I want to keep",
  },
];

/**
 * LEARN — the FAST help path, never plan gated. Each sentence is the whole
 * question, phrased as a how-to so `classifyRippleAgentRoute` routes it to
 * help: what the creator reads is exactly what gets asked.
 */
const LEARN_COMMANDS: readonly AgentCommand[] = [
  {
    id: "learn-tiktok",
    label: "Connect a TikTok account",
    description: "Answered straight away.",
    sentence: "How do I connect a TikTok account?",
  },
  {
    id: "learn-schedule",
    label: "Schedule a post",
    description: "Answered straight away.",
    sentence: "How do I schedule a post?",
  },
  {
    id: "learn-billing",
    label: "Billing and plans",
    description: "Answered straight away.",
    sentence: "How does billing work?",
  },
];

const GROUPS: readonly {
  verb: string;
  icon: React.ReactNode;
  commands: readonly AgentCommand[];
}[] = [
  { verb: "Find", icon: <Search className="h-3 w-3" />, commands: FIND_COMMANDS },
  { verb: "Make", icon: <Wand2 className="h-3 w-3" />, commands: MAKE_COMMANDS },
  { verb: "Do", icon: <ListPlus className="h-3 w-3" />, commands: DO_COMMANDS },
  {
    verb: "Learn",
    icon: <HelpCircle className="h-3 w-3" />,
    commands: LEARN_COMMANDS,
  },
];

/**
 * What a locked command says instead of its description. It has to name the
 * plan AND the way out, in the width of one truncating line, because this is
 * the only refusal a creator ever sees for these commands.
 *
 * ⚠️ IT NAMES MAX AGAIN (2026-08-31), AND THIS TIME THE ROUTE AGREES. Owner,
 * verbatim: *"Allow the new pro plan to have the inspiration page but don't
 * allow them to have the ripple agent"* — all three Ask routes now call
 * `requireResearchAgentUser()` (`RESEARCH_AGENT_PLANS` = MAX / ADMIN, plus an
 * active trial). LITE and PRO keep the inspiration library and the corner help
 * bot; they cannot ask.
 *
 * ⚠️ THIS STRING HAS BEEN WRONG IN BOTH DIRECTIONS. It once read "Max plan.
 * See pricing" while the route admitted LITE, upselling a creator three tiers
 * past what they needed (corrected 2026-08-29 to Lite). Naming Lite is now the
 * mirror-image lie: a creator would buy a tier that still cannot ask. The rule
 * is the same both times — name the tier the SERVER GUARD admits.
 */
export const AGENT_COMMAND_LOCKED_REASON = "Max plan. See pricing";

/**
 * The SECOND refusal, for a "limited" viewer on the three commands that
 * genuinely need the full agent. See `FULL_ONLY_COMMAND_IDS`.
 *
 * ⚠️ NO TIER RESOLVES TO "limited" SINCE 2026-08-31, so this string is not
 * rendered today. Kept with the level itself — the cap machinery is pure,
 * tested, and one ruling away from returning — but corrected to Max so it
 * cannot ship a stale tier name the day it comes back.
 */
// ⚠️ DELIBERATELY NOT BYTE-IDENTICAL to AGENT_COMMAND_LOCKED_REASON. Both name
// Max now, and a "limited" viewer must still be distinguishable from a "help"
// viewer in the rendered output — the tiering suite asserts exactly that.
export const AGENT_COMMAND_FULL_ONLY_REASON = "Max plan for this one. See pricing";

/**
 * The commands a "limited" (LITE) creator must still see greyed, because the
 * SERVER would take the question and then quietly not do the thing:
 *
 *  · `scripts` — script retrieval is `fullAgent`-gated
 *    (app/api/inspiration/ask/route.ts, `retrieved.intent?.aspect === "script"`).
 *  · the two DO sentences — they need `canPropose`, which the route sets from
 *    `fullAgent`, so on LITE the agent has no propose tool to offer a card with.
 *
 * ⚠️ This IS V2's `pro: true` flag, restored. The docblock at the top of this
 * file used to dismiss it as *"a lie waiting to be believed"* on the premise
 * that a PRO/LITE split did not exist here. That premise was false — see the
 * correction there — and dropping the flag is what made these three commands
 * offerable to a creator they quietly do nothing for.
 */
const FULL_ONLY_COMMAND_IDS: ReadonlySet<string> = new Set([
  "scripts",
  "fill-my-week",
  "clear-empty-rows",
]);

export function AgentCommandMenu({ access, onUseTemplate }: AgentCommandMenuProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  // Close on Escape and on a click outside. Both listeners are attached only
  // while the menu is open, so a closed menu costs nothing.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      // Stopped here so Escape closes the MENU without also closing the whole
      // agent — the panel listens for Escape too.
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    }
    function onDown(e: MouseEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  /**
   * The gate, in the SERVER'S OWN two steps
   * (app/api/inspiration/ask/route.ts):
   *
   *  1. LEARN is the help path and is free on every plan.
   *  2. Everything else is corpus research, admitted by
   *     `requireResearchAgentUser()` — MAX / ADMIN / active trial since
   *     2026-08-31. A "help" viewer (FREE, LITE, PRO) sees it all greyed.
   *  3. The three `FULL_ONLY_COMMAND_IDS` additionally need `fullAgent`
   *     (`isProTierFeatureEligible`), so a "limited" viewer sees exactly those
   *     greyed and the rest live. No tier resolves to "limited" today.
   *
   * Greyed, never hidden — a creator who never learns a capability exists
   * never buys it.
   */
  function reasonFor(command: AgentCommand): string | null {
    if (command.id.startsWith("learn-")) return null;
    if (access === "help") return AGENT_COMMAND_LOCKED_REASON;
    if (access === "limited" && FULL_ONLY_COMMAND_IDS.has(command.id))
      return AGENT_COMMAND_FULL_ONLY_REASON;
    return null;
  }

  return (
    <div ref={wrapRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label="Commands"
        data-testid="agent-command-menu-trigger"
        className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-themed text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        <Plus className="h-4 w-4" aria-hidden />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Agent commands"
          data-testid="agent-command-menu"
          // Opens UPWARD: the composer is docked at the bottom of the panel.
          // Width is capped against the viewport so it never overflows at
          // 390px, and the list scrolls rather than growing past the screen.
          className="absolute bottom-full left-0 z-30 mb-2 max-h-[75vh] w-[min(26rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-themed surface-card p-1.5 shadow-lg"
        >
          {GROUPS.map((group) => (
            <div key={group.verb} className="px-1 py-0.5">
              <p className="flex items-center gap-1.5 px-1.5 py-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-dim">
                <span aria-hidden>{group.icon}</span>
                {group.verb}
              </p>
              {group.commands.map((command) => {
                const reason = reasonFor(command);
                const disabled = reason !== null;
                return (
                  <button
                    key={command.id}
                    type="button"
                    role="menuitem"
                    disabled={disabled}
                    data-testid={disabled ? "agent-command-locked" : "agent-command"}
                    title={
                      disabled
                        ? `${command.label} (${reason})`
                        : `${command.label}. ${command.description}`
                    }
                    onClick={() => {
                      onUseTemplate(command.sentence);
                      setOpen(false);
                    }}
                    className={
                      disabled
                        ? "flex w-full cursor-not-allowed items-baseline gap-2 rounded-lg px-1.5 py-1 text-left opacity-60"
                        : "flex w-full items-baseline gap-2 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-themed-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
                    }
                  >
                    {disabled && (
                      <Lock
                        className="h-3 w-3 shrink-0 self-center text-themed-dim"
                        aria-hidden
                      />
                    )}
                    <span className="shrink-0 text-sm font-medium text-themed">
                      {command.label}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-xs text-themed-muted">
                      {disabled ? reason : command.description}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
          <p className="border-t border-themed px-2.5 py-2 text-xs text-themed-dim">
            Commands fill the box. Nothing is sent until you press send.
          </p>
        </div>
      )}
    </div>
  );
}
