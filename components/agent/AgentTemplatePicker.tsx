"use client";

/**
 * AgentTemplatePicker — the Ripple agent's empty state, which is the only
 * moment a creator is actually willing to be told what the thing does.
 *
 * ═══ COMMANDS WITH A DESCRIPTION, GROUPED BY VERB ══════════════════════════
 * Owner, 2026-08-16: *"there should be command pickers with a brief
 * description, figure out default ones like getting inspo vids and adding
 * rows, script ideas, adapting scripts to different niches or campaigns"*.
 *
 * FIND / MAKE / DO / LEARN. Verbs, never feature names: a verb teaches a
 * capability, while "the RAG console" or "transcript retrieval" needs
 * vocabulary the creator does not have yet. Each command carries ONE line of
 * description in the creator's own language ("Full scripts from top videos,
 * not just the hooks", never "transcript retrieval").
 *
 * ═══ THE DIALS (owner: "10 or however many, in whatever niche, creator,
 * format, whatever time period") ═══════════════════════════════════════════
 *
 *     Find [10 ▾] viral [videos ▾] [in my niche ▾] from [this week ▾]
 *
 * Four dials, because that request is four dimensions. A flat row of example
 * sentences teaches exactly one sentence, which people then reuse verbatim
 * forever and never discover the other three. The FIND commands do not
 * duplicate the dials — they DRIVE them: picking "Pull the scripts" sets the
 * type dial to scripts and composes from the same row, so the row stays the
 * one place the request is expressed.
 *
 * ═══ IT FILLS THE COMPOSER, IT DOES NOT SEND ═══════════════════════════════
 * Every command and every dial writes into the input and focuses it. The
 * creator reads the sentence, edits it, then sends. That is how they learn to
 * type their own next time, and it is why no command has an "Ask" button.
 *
 * ═══ A PICKER IS A PROMISE ═════════════════════════════════════════════════
 * If a command produces a shrug, the creator stops trusting the whole surface
 * and does not come back. So every command here is checked against what the
 * agent is actually told it does:
 *
 *  · FIND is TIER 1 in `ASK_SYSTEM_PROMPT` (lib/inspiration/ask.ts): cited
 *    corpus evidence. Its descriptions may promise evidence.
 *  · MAKE is TIER 2: reasoning and creative work, which that prompt names
 *    almost verbatim ("adapting a format to a different tool or niche", "a
 *    beat-by-beat skeleton (hook / setup / payoff / CTA) with the user's niche
 *    substituted in", writing hooks, explaining WHY something works). The
 *    wording below reuses the prompt's own verbs on purpose, and the
 *    descriptions promise a rewrite or a breakdown, never evidence — a TIER 2
 *    answer must never wear a fake citation.
 *  · DO is BUILT and LIVE. Its commands compose a sentence that routes to the
 *    agent's planner tool, which answers with a PROPOSAL rather than with rows:
 *    the confirm card (components/inspiration/AskProposalCard.tsx) is what
 *    turns it into planner rows, and only when a human presses it. Like every
 *    other command here they FILL THE COMPOSER and do not send. PRO and MAX
 *    only, through the same `pro` flag every other gated command uses.
 *
 *    ⛳ There is no longer an `unavailable` state. It existed for exactly these
 *    two commands while the action layer was unbuilt; a flag with no setter is
 *    dead flexibility, so it was deleted with them rather than left armed.
 *  · LEARN routes to the FAST help path, which has never been plan gated. Its
 *    description says "straight away" on purpose: it sets the expectation that
 *    this answer is instant while research takes minutes.
 *
 * ═══ TIERING IS VISIBLE, NEVER HIDDEN ══════════════════════════════════════
 * A PRO-only command shown to a LITE creator is GREYED with the reason, not
 * removed, and the upgrade path sits in the same viewport (the
 * `PlanRefusalNotice` docked above the composer). Hiding it would mean a LITE
 * creator never learns the fuller agent exists.
 *
 * There is deliberately NO slash-command menu and no hook for one (owner:
 * *"no slash commands"*).
 */

import { useMemo, useState } from "react";
import { Search, Wand2, ListPlus, HelpCircle, Lock } from "lucide-react";
import type { RippleAgentAccess } from "@/lib/agent/ripple-agent-route";

export interface AgentTemplatePickerProps {
  access: RippleAgentAccess;
  /** The creator's real campaign names, already fetched by AskPanel. */
  campaigns: readonly { name: string }[];
  /** The creator's real niche names, already fetched by AskPanel. */
  niches: readonly { name: string }[];
  /** Writes the assembled sentence into the composer and focuses it. */
  onUseTemplate: (sentence: string) => void;
}

/** The resolved state of the four dials, handed to every command's builder. */
interface Dials {
  count: string;
  type: string;
  /** Already carries its preposition, e.g. "in my niche" or "for Phrasly". */
  scope: string;
  time: string;
}

const COUNTS = ["5", "10", "20"] as const;

/**
 * The TYPE dial. `pro` marks the one option the limited agent genuinely cannot
 * serve: `app/api/inspiration/ask/route.ts` drops transcript retrieval below
 * the full agent, so offering it would be the picker lying. It stays visible,
 * disabled, with the reason in its label.
 *
 * The values are the plural nouns `classifyAskEntityIntent`
 * (lib/inspiration/ask-intent.ts) already recognises, so a composed sentence
 * always classifies as research rather than falling through to the fast path.
 */
const TYPES: readonly { value: string; label: string; pro?: boolean }[] = [
  { value: "videos", label: "videos" },
  { value: "hooks", label: "hooks" },
  { value: "formats", label: "formats" },
  { value: "creators", label: "creators" },
  { value: "scripts", label: "scripts", pro: true },
];

const TIMES = ["this week", "this month", "right now"] as const;

/**
 * The LEARN dial. Each option carries the WHOLE question, phrased as a how-to
 * so `classifyRippleAgentRoute` sends it down the fast help path: the sentence
 * the creator reads is exactly the sentence that gets asked.
 */
const LEARN_TOPICS: readonly { value: string; label: string }[] = [
  { value: "How do I connect a TikTok account?", label: "connect a TikTok account" },
  { value: "How do I schedule a post?", label: "schedule a post" },
  { value: "How do I plan a week of videos?", label: "plan a week of videos" },
  { value: "How do I track earnings for a campaign?", label: "track campaign earnings" },
  { value: "How does billing work?", label: "billing and plans" },
];

interface AgentCommand {
  id: string;
  label: string;
  description: string;
  /** PRO / MAX only. Greyed with a reason for everyone else. */
  pro?: boolean;
  /** Sets the type dial before composing, so the row reflects the command. */
  setsType?: string;
  build: (d: Dials) => string;
}

/**
 * FIND — retrieval, TIER 1. Every description may promise evidence because
 * every one of these is answered from cited corpus rows.
 */
const FIND_COMMANDS: readonly AgentCommand[] = [
  {
    id: "top-videos",
    label: "Top videos in my niche",
    description: "The best performing videos in your niche, with the numbers.",
    setsType: "videos",
    build: (d) => `Find the top ${d.count} viral videos ${d.scope} from ${d.time}`,
  },
  {
    id: "creator-watch",
    label: "What a creator is doing",
    description: "A creator's recent hits and what they have in common.",
    setsType: "creators",
    build: (d) =>
      `Which creators are winning ${d.scope} ${d.time}, and what do their recent hits have in common?`,
  },
  {
    id: "formats",
    label: "Formats that are working",
    description: "Which formats are landing in your niche right now.",
    setsType: "formats",
    build: (d) => `Which formats are working ${d.scope} ${d.time}?`,
  },
  {
    id: "scripts",
    label: "Pull the scripts",
    description: "Full scripts from top videos, not just the hooks.",
    pro: true,
    setsType: "scripts",
    build: (d) =>
      `Pull the full scripts from the top ${d.count} videos ${d.scope} from ${d.time}`,
  },
];

/**
 * MAKE — TIER 2, creative. Works today with no new capability: the wording of
 * each `build` reuses `ASK_SYSTEM_PROMPT`'s own verbs so the agent recognises
 * the request. Descriptions promise a rewrite or a breakdown, never evidence.
 */
const MAKE_COMMANDS: readonly AgentCommand[] = [
  {
    id: "script-ideas",
    label: "Script ideas",
    description: "Fresh angles for your campaign, built on what is working now.",
    build: (d) => `Give me script ideas ${d.scope}, built on what is working ${d.time}`,
  },
  {
    id: "adapt-script",
    label: "Adapt a script to my niche",
    description: "Take a format that worked elsewhere and rewrite it for you.",
    pro: true,
    build: (d) =>
      `Take a format that is working ${d.scope} and adapt it into a beat by beat script for my niche`,
  },
  {
    id: "write-hooks",
    label: "Write hooks",
    description: "Opening lines in the style of what is performing.",
    build: (d) => `Write hooks ${d.scope} in the style of the hooks performing ${d.time}`,
  },
  {
    id: "why-worked",
    label: "Why did this work",
    description: "Break down what made a video land, beat by beat.",
    build: (d) =>
      `Break down beat by beat why the top videos ${d.scope} ${d.time} worked`,
  },
];

/**
 * DO — actions. ✅ LIVE as of the confirm card
 * (components/inspiration/AskProposalCard.tsx).
 *
 * ═══ THEY STILL FILL THE COMPOSER, THEY STILL DO NOT SEND ══════════════════
 * "Wired to produce a proposal" does NOT mean these bypass the composer. The
 * sentence goes in the box, the creator reads and edits it, and the agent's
 * planner tool answers with a PROPOSAL, which renders as a confirm card under
 * the answer. So there are two humans-in-the-loop moments, not zero: the send,
 * and then the confirm. That is the owner's actual ask — *"instead of the agent
 * doing it automatically there's a button that pops up"* — and a command that
 * silently planned rows on click would be the thing being replaced.
 *
 * The `build` wording is unchanged and load-bearing: "add them to my planner as
 * rows" is what routes the question to the planner tool rather than to plain
 * research.
 *
 * ⚠️ PRO AND MAX ONLY, via `pro: true` and the SAME `reasonFor` every other
 * command uses. No second tier check was added — one gate, one reason string,
 * one upgrade path (`PlanRefusalNotice`, docked in the same viewport). A LITE
 * creator keeps seeing them greyed, because a creator who never learns a
 * capability exists never buys it.
 */
const DO_COMMANDS: readonly AgentCommand[] = [
  {
    id: "fill-week",
    label: "Fill my week",
    description: "Find videos in your niche and add them as planner rows.",
    pro: true,
    build: (d) =>
      `Find viral videos ${d.scope} from ${d.time} and add them to my planner as rows`,
  },
  {
    id: "campaign-week",
    label: "Plan a campaign week",
    description: "Add a week of rows to a campaign, ready to film.",
    pro: true,
    build: (d) => `Add a week of planner rows ${d.scope}, ready to film`,
  },
];

/** A scope option carries its own preposition so the sentence stays grammatical. */
interface ScopeOption {
  value: string;
  label: string;
  phrase: string;
}

function Dial({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="inline-flex items-center">
      <span className="sr-only">{label}</span>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="max-w-[11rem] truncate rounded-md border border-[color-mix(in_srgb,var(--color-primary)_35%,transparent)] bg-[color-mix(in_srgb,var(--color-primary)_8%,transparent)] px-1.5 py-0.5 text-control font-medium text-[var(--color-primary)] outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
      >
        {children}
      </select>
    </label>
  );
}

function VerbGroup({
  verb,
  icon,
  children,
}: {
  verb: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="border border-themed px-3.5 py-3">
      <p className="flex items-center gap-1.5 font-mono text-micro uppercase text-themed-muted">
        <span aria-hidden className="text-themed-dim">
          {icon}
        </span>
        {verb}
      </p>
      <div className="mt-2.5">{children}</div>
    </section>
  );
}

/**
 * One command. Two states, and the DISABLED one still says why:
 *  · live → fills the composer on click.
 *  · pro  → greyed, padlock, "Pro and Max". The upgrade button lives in the
 *           refusal notice docked in the same viewport.
 */
function CommandCard({
  command,
  disabledReason,
  onSelect,
}: {
  command: AgentCommand;
  disabledReason: string | null;
  onSelect: () => void;
}) {
  const disabled = disabledReason !== null;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onSelect}
      data-testid={disabled ? "agent-command-locked" : "agent-command"}
      title={disabled ? `${command.label} (${disabledReason})` : command.label}
      className={
        disabled
          ? "w-full cursor-not-allowed border border-themed bg-black/[0.03] px-3 py-2 text-left opacity-70 dark:bg-white/[0.04]"
          : "w-full border border-themed px-3 py-2 text-left transition-colors hover:border-[color-mix(in_srgb,var(--color-primary)_45%,transparent)] hover:bg-themed-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
      }
    >
      <span className="flex items-center gap-1.5 text-sm font-medium text-themed">
        {command.pro && disabled ? (
          <Lock className="h-3 w-3 shrink-0 text-themed-dim" aria-hidden />
        ) : null}
        {command.label}
      </span>
      <span className="mt-0.5 block text-xs leading-relaxed text-themed-muted">
        {command.description}
      </span>
      {disabled && (
        <span className="mt-1 block font-mono text-micro uppercase text-[var(--color-warning)]">
          {disabledReason}
        </span>
      )}
    </button>
  );
}

export function AgentTemplatePicker({
  access,
  campaigns,
  niches,
  onUseTemplate,
}: AgentTemplatePickerProps) {
  const full = access === "full";

  // The SCOPE dial: "my niche" first (always valid, and the honest default for
  // a creator with nothing set up yet), then their real niches, then their real
  // campaigns. Built from the lists AskPanel already fetched for the suggestion
  // chips — no second fetch, same rule that keeps buildAskSuggestions pure and
  // fed from one place.
  const scopes = useMemo<ScopeOption[]>(() => {
    const out: ScopeOption[] = [
      { value: "my-niche", label: "my niche", phrase: "in my niche" },
    ];
    for (const n of niches) {
      const name = n.name.trim();
      if (name) out.push({ value: `niche:${name}`, label: name, phrase: `in ${name}` });
    }
    for (const c of campaigns) {
      const name = c.name.trim();
      if (name)
        out.push({ value: `campaign:${name}`, label: name, phrase: `for ${name}` });
    }
    return out;
  }, [campaigns, niches]);

  const [count, setCount] = useState<string>("10");
  const [type, setType] = useState<string>("videos");
  const [scope, setScope] = useState<string>("my-niche");
  const [time, setTime] = useState<string>("this week");
  const [topic, setTopic] = useState<string>(LEARN_TOPICS[0]!.value);

  const scopePhrase = scopes.find((s) => s.value === scope)?.phrase ?? "in my niche";

  function reasonFor(command: AgentCommand): string | null {
    if (command.pro && !full) return "Pro and Max";
    // The whole research path is a paid feature; a help-only viewer sees every
    // FIND and MAKE command greyed for the plan reason rather than an empty
    // screen that never says the agent can do more.
    if (access === "help") return "Paid plans";
    return null;
  }

  function runCommand(command: AgentCommand) {
    if (command.setsType) setType(command.setsType);
    onUseTemplate(
      command.build({
        count,
        type: command.setsType ?? type,
        scope: scopePhrase,
        time,
      }),
    );
  }

  return (
    <div
      data-testid="agent-template-picker"
      className="mx-auto grid w-full max-w-2xl gap-2.5 text-left"
    >
      <VerbGroup verb="Find" icon={<Search className="h-3 w-3" />}>
        {/* The dial row. The four FIND commands below DRIVE this row rather
            than duplicating it, so the request is expressed in exactly one
            place and every dimension stays visible and changeable. */}
        <p className="flex flex-wrap items-center gap-1.5 text-sm leading-7 text-themed">
          Find
          <Dial label="How many" value={count} onChange={setCount}>
            {COUNTS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Dial>
          viral
          <Dial label="What kind" value={type} onChange={setType}>
            {TYPES.map((t) => (
              <option key={t.value} value={t.value} disabled={t.pro && !full}>
                {t.pro && !full ? `${t.label} (Pro and Max)` : t.label}
              </option>
            ))}
          </Dial>
          <Dial label="Where to look" value={scope} onChange={setScope}>
            {scopes.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </Dial>
          from
          <Dial label="Which period" value={time} onChange={setTime}>
            {TIMES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Dial>
        </p>
        <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
          {FIND_COMMANDS.map((c) => (
            <CommandCard
              key={c.id}
              command={c}
              disabledReason={reasonFor(c)}
              onSelect={() => runCommand(c)}
            />
          ))}
        </div>
      </VerbGroup>

      <VerbGroup verb="Make" icon={<Wand2 className="h-3 w-3" />}>
        <div className="grid gap-2 sm:grid-cols-2">
          {MAKE_COMMANDS.map((c) => (
            <CommandCard
              key={c.id}
              command={c}
              disabledReason={reasonFor(c)}
              onSelect={() => runCommand(c)}
            />
          ))}
        </div>
      </VerbGroup>

      <VerbGroup verb="Do" icon={<ListPlus className="h-3 w-3" />}>
        <div className="grid gap-2 sm:grid-cols-2">
          {DO_COMMANDS.map((c) => (
            <CommandCard
              key={c.id}
              command={c}
              disabledReason={reasonFor(c)}
              onSelect={() => runCommand(c)}
            />
          ))}
        </div>
        {/* Says the confirm step OUT LOUD, before the click. A creator who
            thinks "Fill my week" writes rows immediately will not press it. */}
        <p className="mt-2 text-xs leading-relaxed text-themed-dim">
          The agent never writes to your planner on its own. It shows you the
          rows it found, and you press confirm.
        </p>
      </VerbGroup>

      <VerbGroup verb="Learn" icon={<HelpCircle className="h-3 w-3" />}>
        <p className="flex flex-wrap items-center gap-1.5 text-sm leading-7 text-themed">
          How do I
          <Dial label="Which topic" value={topic} onChange={setTopic}>
            {LEARN_TOPICS.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </Dial>
        </p>
        <p className="mt-1 text-xs leading-relaxed text-themed-muted">
          Anything about using Ripple. Answers straight away.
        </p>
        <button
          type="button"
          data-testid="agent-command-learn"
          onClick={() => onUseTemplate(topic)}
          className="mt-2 inline-flex items-center rounded-md border border-themed px-2.5 py-1 text-control font-medium text-themed-muted transition-colors hover:bg-themed-hover hover:text-themed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color-mix(in_srgb,var(--color-primary)_60%,transparent)]"
        >
          Put this in the box
        </button>
      </VerbGroup>
    </div>
  );
}
