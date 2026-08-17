"use client";

/**
 * AgentCommandMenu — the commands, in a menu next to the composer.
 *
 * ═══ WHY THIS REPLACED THE WALL ════════════════════════════════════════════
 * Owner, 2026-08-17, looking at the real screen: the empty state was a
 * SIXTEEN-CARD grid of commands plus four dials, a subtitle and three
 * capability bullets, stacked above the input. It filled the viewport before
 * the creator had typed anything, and it pushed the suggestion pills into a
 * one-per-row column. A menu is the same information at a tenth of the space:
 * closed it is one icon, open it is a list you scan in a second.
 *
 * What survives from the old picker, deliberately:
 *  · The commands themselves, and their one-line descriptions in the
 *    creator's own words.
 *  · The FIND / MAKE / DO / LEARN grouping. Verbs, never feature names.
 *  · IT FILLS THE COMPOSER, IT DOES NOT SEND. The creator reads the sentence,
 *    edits it, then sends. That is how they learn to type their own, and it is
 *    why no item here has an "Ask" button.
 *  · TIERING IS VISIBLE, NEVER HIDDEN. A PRO-only command is greyed with the
 *    reason for everyone else, never removed — a creator who never learns a
 *    capability exists never buys it.
 *
 * What did NOT survive: the four dials (count / type / scope / period). They
 * were a second way to express the same request and they are what made the
 * block a wall. The sentence each command writes carries sensible defaults
 * ("10", "in my niche", "this week") and lands in an editable composer, which
 * is the same dial with none of the chrome.
 *
 * There is deliberately NO slash-command menu and no hook for one (owner:
 * *"no slash commands"*).
 */

import { useEffect, useRef, useState } from "react";
import { Search, Wand2, ListPlus, HelpCircle, Lock, Plus } from "lucide-react";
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
  /** PRO / MAX only. Greyed with a reason for everyone else. */
  pro?: boolean;
  sentence: string;
}

/**
 * The defaults the old dial row held. A creator who wants 20 instead of 10, or
 * last month instead of this week, edits the sentence in the composer — which
 * is where they were going to end up anyway.
 */
const SCOPE = "in my niche";
const TIME = "this week";

/**
 * FIND — retrieval, TIER 1 in `ASK_SYSTEM_PROMPT` (lib/inspiration/ask.ts):
 * cited corpus evidence. These descriptions may promise evidence.
 */
const FIND_COMMANDS: readonly AgentCommand[] = [
  {
    id: "top-videos",
    label: "Top videos",
    description: "Best performers in your niche, with the numbers.",
    sentence: `Find the top 10 viral videos ${SCOPE} from ${TIME}`,
  },
  {
    id: "creator-watch",
    label: "What a creator is doing",
    description: "Their recent hits and what they have in common.",
    sentence: `Which creators are winning ${SCOPE} ${TIME}, and what do their recent hits have in common?`,
  },
  {
    id: "formats",
    label: "Formats that are working",
    description: "Which formats are landing right now.",
    sentence: `Which formats are working ${SCOPE} ${TIME}?`,
  },
  {
    id: "scripts",
    label: "Pull the scripts",
    description: "Full scripts, not just the hooks.",
    pro: true,
    sentence: `Pull the full scripts from the top 10 videos ${SCOPE} from ${TIME}`,
  },
];

/**
 * MAKE — TIER 2, creative. Each sentence reuses `ASK_SYSTEM_PROMPT`'s own
 * verbs so the agent recognises the request. Descriptions promise a rewrite or
 * a breakdown, never evidence: a TIER 2 answer must not wear a fake citation.
 */
const MAKE_COMMANDS: readonly AgentCommand[] = [
  {
    id: "script-ideas",
    label: "Script ideas",
    description: "Fresh angles built on what is working now.",
    sentence: `Give me script ideas ${SCOPE}, built on what is working ${TIME}`,
  },
  {
    id: "adapt-script",
    label: "Adapt a script",
    description: "A format that worked elsewhere, rewritten for you.",
    pro: true,
    sentence: `Take a format that is working ${SCOPE} and adapt it into a beat by beat script for my niche`,
  },
  {
    id: "write-hooks",
    label: "Write hooks",
    description: "Opening lines in the style of what performs.",
    sentence: `Write hooks ${SCOPE} in the style of the hooks performing ${TIME}`,
  },
  {
    id: "why-worked",
    label: "Why did this work",
    description: "What made a video land, beat by beat.",
    sentence: `Break down beat by beat why the top videos ${SCOPE} ${TIME} worked`,
  },
];

/**
 * DO — actions, live through the confirm card
 * (components/inspiration/AskProposalCard.tsx). The wording is load-bearing:
 * "add them to my planner as rows" is what routes the question to the planner
 * tool. The agent answers with a PROPOSAL; a human presses confirm.
 */
const DO_COMMANDS: readonly AgentCommand[] = [
  {
    id: "fill-week",
    label: "Fill my week",
    description: "Find videos and add them as planner rows.",
    pro: true,
    sentence: `Find viral videos ${SCOPE} from ${TIME} and add them to my planner as rows`,
  },
  {
    id: "campaign-week",
    label: "Plan a campaign week",
    description: "A week of rows, ready to film.",
    pro: true,
    sentence: `Add a week of planner rows ${SCOPE}, ready to film`,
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

  function reasonFor(command: AgentCommand): string | null {
    if (command.id.startsWith("learn-")) return null;
    if (command.pro && access !== "full") return "Pro and Max";
    // The whole research path is a paid feature; a help-only viewer sees every
    // FIND, MAKE and DO command greyed for the plan reason rather than a menu
    // that never says the agent can do more.
    if (access === "help") return "Paid plans";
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
        className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-themed text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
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
          className="absolute bottom-full left-0 z-30 mb-2 max-h-[60vh] w-[min(21rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-themed surface-card p-1.5 shadow-lg"
        >
          {GROUPS.map((group) => (
            <div key={group.verb} className="px-1 py-1">
              <p className="flex items-center gap-1.5 px-1.5 py-1 font-mono text-micro uppercase text-themed-dim">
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
                        ? "flex w-full cursor-not-allowed items-baseline gap-2 rounded-lg px-1.5 py-1.5 text-left opacity-60"
                        : "flex w-full items-baseline gap-2 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-themed-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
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
          {/* Says the confirm step OUT LOUD, before the click. A creator who
              thinks "Fill my week" writes rows immediately will not press it. */}
          <p className="border-t border-themed px-2.5 py-2 text-xs leading-relaxed text-themed-dim">
            Commands fill the box so you can edit them. The agent never writes
            to your planner on its own.
          </p>
        </div>
      )}
    </div>
  );
}
