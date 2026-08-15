/**
 * lib/editor/onboarding-roadmap-shared.ts — client-safe editor onboarding
 * roadmap builder (no Prisma / network deps).
 *
 * Owner, verbatim (2026-08-14): *"Also joining the Discord should be in the
 * editor onboarding flow. When an editor makes an account there should be an
 * onboarding flow for them. Joining the discord, adding their paypal email,
 * signing whatever document (tax document), and uploading it, and whatever
 * else they have to do before they're able to accept jobs."* Followed by:
 * *"the discord agent shouldnt tell them how to onboard I mean triggering the
 * join discord flow should be apart of the onboarding roadmap"*.
 *
 * ═══ THIS IS THE SAME SHAPE AS lib/creator/onboarding-roadmap-shared.ts, ═══
 * ═══ ON PURPOSE ══════════════════════════════════════════════════════════
 * Steps / trail / done / total / pct / nextStep, built by ONE pure function
 * from a signals bag. `RoadmapJourneyTrack` and the pct/step-list rendering
 * pattern (`CreatorOnboardingRoadmapCard`) are REUSED, not re-invented — see
 * `components/editor/EditorOnboardingView.tsx`.
 *
 * ═══ ONLY THREE STEPS, AND NONE OF THEM ARE EVER "SKIPPED" AS A ROUTE, ═════
 * ═══ EXCEPT ONE ═════════════════════════════════════════════════════════
 * Unlike the creator roadmap (whose Discord step is skipped whenever the
 * per-user OAuth LINK is unconfigured), the editor "discord" step is skipped
 * only when the MEMBERSHIP check itself is unconfigured
 * (`DISCORD_BOT_TOKEN` / `DISCORD_COMMUNITY_GUILD_ID` unset — `discord.reason
 * === "not_configured"`). That is deliberate and mirrors the creator
 * precedent exactly: a required step nobody can complete would lock every
 * editor in every environment out of the marketplace forever, since NEITHER
 * env var is set on any deployment today (`lib/discord/community-config.ts`).
 * The moment the owner configures the bot, the step stops skipping and starts
 * counting for real. Every OTHER outcome (not_linked, not_in_guild,
 * bot_misconfigured, rate_limited, unreachable) is NOT skipped — it is simply
 * unmet, and blocks completion until it resolves.
 */

/** What the roadmap needs to know about the Discord half of onboarding. */
export interface EditorOnboardingDiscordGate {
  readonly allowed: boolean;
  readonly reason: string;
  readonly message: string;
  readonly joinUrl: string;
  readonly actionLabel: string;
  readonly userActionable: boolean;
}

export type EditorOnboardingStepId = "discord" | "paypal" | "tax";

export interface EditorOnboardingStep {
  id: EditorOnboardingStepId;
  title: string;
  description: string;
  completed: boolean;
  /** See the module docblock — only ever true for "discord", and only when
   *  the bot is unconfigured on this deployment. */
  skipped: boolean;
}

export interface EditorOnboardingRoadmap {
  steps: EditorOnboardingStep[];
  trail: Array<{ status: "done" | "upcoming"; completed: boolean }>;
  done: number;
  total: number;
  pct: number;
  nextStep: EditorOnboardingStep | null;
  /** True once every non-skipped step is complete. THE single completion fact
   *  — see `isEditorOnboardingComplete`, which is the one predicate the
   *  layout guard, the claim API and this card's own "100%" state all read. */
  complete: boolean;
  /** Carried through verbatim so a surface can render the Discord CTA (join
   *  link, "Connect Discord", or the honest not-our-fault sentence) without a
   *  second fetch — see `lib/discord/payout-gate.ts` for what built it. */
  discord: EditorOnboardingDiscordGate;
  hasDestination: boolean;
  paypalEmailMasked: string | null;
  usPerson: boolean | null;
  hasTaxForm: boolean;
}

export interface EditorOnboardingSignals {
  discord: EditorOnboardingDiscordGate;
  hasDestination: boolean;
  paypalEmailMasked: string | null;
  usPerson: boolean | null;
  hasTaxForm: boolean;
  /** `getEditorTaxFormStatus(...).satisfied` — BOTH the residency answer and
   *  the filed certificate, not just one. */
  taxSatisfied: boolean;
}

export function buildEditorOnboardingRoadmap(
  signals: EditorOnboardingSignals,
): EditorOnboardingRoadmap {
  // See the module docblock: skip ONLY the specific, in-every-environment
  // "we haven't configured the bot" outcome. Every other refusal blocks.
  const discordSkipped = signals.discord.reason === "not_configured";

  const steps: EditorOnboardingStep[] = [
    {
      id: "discord",
      title: "Join the Ripple Discord",
      description:
        "We assign your editor role and open your private channel once you're in.",
      completed: signals.discord.allowed,
      skipped: discordSkipped,
    },
    {
      id: "paypal",
      title: "Add your PayPal payout email",
      description: "Where Ripple sends your pay, by hand, once you withdraw.",
      completed: signals.hasDestination,
      skipped: false,
    },
    {
      id: "tax",
      title: "Sign and upload your tax form",
      description:
        "A W-9 if you're a US person, a W-8BEN otherwise. Required before your first payment.",
      completed: signals.taxSatisfied,
      skipped: false,
    },
  ];

  const countable = steps.filter((s) => !s.skipped);
  const done = countable.filter((s) => s.completed).length;
  const total = countable.length;
  const pct = total > 0 ? Math.round((done / total) * 100) : 100;
  const trail = countable.map((s) => ({
    status: s.completed ? ("done" as const) : ("upcoming" as const),
    completed: s.completed,
  }));
  const nextStep = steps.find((s) => !s.skipped && !s.completed) ?? null;

  return {
    steps,
    trail,
    done,
    total,
    pct,
    nextStep,
    complete: nextStep === null,
    discord: signals.discord,
    hasDestination: signals.hasDestination,
    paypalEmailMasked: signals.paypalEmailMasked,
    usPerson: signals.usPerson,
    hasTaxForm: signals.hasTaxForm,
  };
}

/**
 * THE single completion predicate. Used by the layout guard (client), the
 * claim API (server) and this roadmap's own "you're all set" display — so the
 * three surfaces can never disagree about what "onboarded" means. Do not
 * re-derive this anywhere; read `roadmap.complete` or call this on a roadmap
 * you already have.
 */
export function isEditorOnboardingComplete(
  roadmap: Pick<EditorOnboardingRoadmap, "complete">,
): boolean {
  return roadmap.complete;
}
