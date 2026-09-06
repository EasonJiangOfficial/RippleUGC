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
 * ═══ THE DISCORD STEP HAS FOUR STATES, NOT TWO ═════════════════════════════
 * `EditorDiscordRequirement` (below) is the ONE verdict this step reads, and
 * `editorDiscordRequirement` in `lib/editor/onboarding.ts` is the ONE function
 * that produces it — from `discordJoinBlocks`, the same predicate the creator
 * roadmap and the auto-editing gate read. Nothing here re-derives it from
 * `discord.reason`; two hand-written copies of "which failures are real" is
 * how one surface blocks somebody another surface has already let through.
 *
 * ⚠️ THE INDETERMINATE VALVE IS A LAUNCH BLOCKER FIX, NOT A NICETY (2026-08-15).
 * The step used to be skipped only on `not_configured`, so `bot_misconfigured`,
 * `rate_limited` and `unreachable` left it INCOMPLETE — and `roadmap.complete`
 * is what `claimEditRequest` refuses on. One rate limit on our bot token and NO
 * EDITOR ANYWHERE could claim any job, which is to say could earn anything.
 * Those three answers are not statements about the editor at all; they are
 * statements about our infrastructure. So they set `optional`: the step is
 * shown, honest, and NOT enforced — exactly the creator roadmap's escape valve
 * (`CreatorOnboardingStep.optional`), copied on purpose so the two cannot drift.
 *
 * Fail OPEN on infrastructure, CLOSED only on a real answer. The cost of
 * failing open is an editor briefly not in the Discord, which the provisioning
 * sweep reconciles the moment the outage ends. The cost of failing closed is
 * every editor locked out of work, and out of pay.
 *
 * ⚠️ AND `not_configured` JOINED THE INDETERMINATE SET ON 2026-08-29. It used to
 * SKIP the step, on the reading that an unconfigured deployment has no Discord.
 * That silently waived the owner's payout rule for every editor whenever the
 * config was merely WRONG — see `not_required` below. The step now shows for it
 * too, unenforced and honest: pending on us, not done, and not the editor's
 * fault. WORK still flows; the money gate is the half that closes.
 */

/**
 * What Discord actually told us about THIS editor, as one verdict.
 *
 * ⚠️ PRODUCED IN EXACTLY ONE PLACE — `editorDiscordRequirement`
 * (lib/editor/onboarding.ts) — and read by BOTH the roadmap and
 * `lib/editor/withdrawal.ts`. That is the whole point: the requirement for
 * getting PAID and the requirement shown at ONBOARDING are the same fact, so
 * an editor can never be told "all set", do the work, and then be refused.
 */
export type EditorDiscordRequirement =
  /** Discord affirmatively confirmed the linked account is in the guild. */
  | "met"
  /**
   * There is no Discord requirement at all, so the step is SKIPPED and the
   * payout gate does not refuse on it.
   *
   * ⛔ NO LIVE MEMBERSHIP ANSWER PRODUCES THIS ANY MORE (owner, 2026-08-29).
   * `not_configured` used to map here, on the reasoning that a deployment with
   * no bot token has nothing to join. That reasoning let a MISCONFIGURATION
   * silently waive the owner's payout rule for every editor — production's real
   * state until 2026-08-29, where the config was placeholder text and nothing on
   * any surface said the rule was off. We cannot tell "there is no Discord" from
   * "we forgot to configure ours" by reading env vars, and only one of the two
   * is safe to pay out on, so `editorDiscordRequirement` now answers
   * `indeterminate` there instead. Pinned by a guard test: if a future edit
   * makes any membership reason produce `not_required` again, it goes red.
   *
   * The value stays in the union (and `buildEditorOnboardingRoadmap` still
   * honours it) as the pure builder's way to express a genuinely absent
   * requirement — but adding a producer for it is re-adding the money waiver.
   */
  | "not_required"
  /** `not_linked` / `not_in_guild` — a real answer ABOUT THE EDITOR. Blocks. */
  | "unmet"
  /**
   * `bot_misconfigured` / `rate_limited` / `unreachable` — answers about US, not
   * about the editor. Never blocks WORK. Money is the one place this still
   * refuses (fail closed), and it refuses under its own honest name.
   */
  | "indeterminate";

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
  /** See the module docblock — only ever true for "discord", and only on a
   *  `not_required` verdict, which no live membership answer produces any more
   *  (owner, 2026-08-29). An unconfigured bot is `indeterminate` ⇒ `optional`. */
  skipped: boolean;
  /**
   * SHOWN, but not required: it applies, we just cannot enforce it honestly.
   * Only ever true for "discord", and only on an INDETERMINATE membership
   * answer. Excluded from `done`/`total`/`pct`/`trail`/`nextStep` and from
   * `complete` — see the module docblock, and `CreatorOnboardingStep.optional`,
   * which this mirrors.
   */
  optional?: boolean;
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
  /**
   * PRESENTATION ONLY, and attached AFTER the build — see `editorOnboardingPutAway`.
   *
   * Optional because `buildEditorOnboardingRoadmap` never produces it: the pure
   * builder cannot see a database. Exactly one place hangs it on,
   * `GET /api/editor/onboarding`, which is why the claim gate
   * (`claimEditRequest` → `getEditorOnboardingRoadmap`) is structurally unable
   * to read it.
   */
  display?: EditorOnboardingDisplay;
  /**
   * THE BRIEF'S ACKNOWLEDGEMENT — the OTHER half of "onboarded", and the half
   * `complete` above deliberately does not contain.
   *
   * `complete` is the three LIVE predicates (Discord / PayPal / tax) and is
   * what `claimEditRequest` refuses on. `acknowledged` is
   * `!editorOnboardingBlocks(profile)` (lib/editor/auth.ts) — the one fact
   * `requireEditor` gates EVERY /api/editor route on, and the one write
   * `completeEditorOnboarding` makes. They are two different questions on
   * purpose (lib/editor/provisioning.ts, `setEditorOnboardingDismissed`'s
   * docblock: *"`onboardingCompletedAt` stays the truth for the acknowledged
   * brief, and the roadmap's Discord / PayPal / tax steps stay live
   * predicates"*).
   *
   * ⚠️ OPTIONAL, AND ATTACHED AFTER THE BUILD, exactly like `display` —
   * `buildEditorOnboardingRoadmap` is pure and cannot see a database. Exactly
   * one place hangs it on: `GET /api/editor/onboarding`, which computes it
   * with the gate's OWN predicate rather than a second copy of it.
   */
  acknowledged?: boolean;
}

/**
 * The editor's DISPLAY preferences for the onboarding page, as booleans for the
 * client (the column is `EditorProfile.onboardingDismissedAt`; the exact instant
 * is of no interest to any surface, only whether it is set).
 */
export interface EditorOnboardingDisplay {
  /** The editor put the page away. REVERSIBLE — editor Settings brings it back. */
  readonly dismissed: boolean;
}

/**
 * Should the onboarding page and its nav row be HIDDEN for this editor?
 *
 * The single predicate every surface asks, mirroring `creatorRoadmapPutAway`
 * (lib/creator/onboarding-roadmap-shared.ts) deliberately so the two cannot
 * drift. Absent `display` fails OPEN to visible.
 *
 * ⚠️ "Hidden" is the whole meaning. It says nothing about whether onboarding is
 * finished — ask `isEditorOnboardingComplete` for that, which reads only the
 * live predicates. ⛔ DO NOT use this one to gate a claim, a withdrawal, the
 * `app/editor/layout.tsx` workspace lock, or any other requirement.
 */
export function editorOnboardingPutAway(
  roadmap: Pick<EditorOnboardingRoadmap, "display"> | null | undefined,
): boolean {
  return roadmap?.display?.dismissed === true;
}

export interface EditorOnboardingSignals {
  discord: EditorOnboardingDiscordGate;
  /**
   * ⚠️ REQUIRED, DELIBERATELY. Making it optional would let a future caller
   * forget it and silently fall back to a second reading of `discord.reason` —
   * which is the drift this whole type exists to prevent. There is exactly one
   * production caller (`getEditorOnboardingRoadmap`); a new one gets a compile
   * error rather than a wrong answer.
   */
  discordRequirement: EditorDiscordRequirement;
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
  // ONE verdict, produced once, read here. See the module docblock.
  const requirement = signals.discordRequirement;

  const steps: EditorOnboardingStep[] = [
    {
      id: "discord",
      title: "Join the Ripple Discord",
      description:
        "We assign your editor role and open your private channel once you're in.",
      completed: requirement === "met",
      // Nothing to join on this deployment: the step does not apply at all.
      skipped: requirement === "not_required",
      // ── THE ESCAPE VALVE. Shown and honest, but never enforced. ──────────
      // Without it a Discord outage blocks the roadmap, which blocks claiming,
      // which stops every editor earning. See the module docblock.
      optional: requirement === "indeterminate",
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

  // COUNTABLE = neither skipped (does not apply) nor optional (applies, but is
  // not enforceable honestly right now). Same rule as the creator roadmap.
  const countable = steps.filter((s) => !s.skipped && s.optional !== true);
  const done = countable.filter((s) => s.completed).length;
  const total = countable.length;
  const pct = total > 0 ? Math.round((done / total) * 100) : 100;
  const trail = countable.map((s) => ({
    status: s.completed ? ("done" as const) : ("upcoming" as const),
    completed: s.completed,
  }));
  // An optional step is never THE next thing: Discord is FIRST, so an outage
  // would otherwise capture the card's one "Continue" CTA for every editor.
  const nextStep =
    steps.find((s) => !s.skipped && s.optional !== true && !s.completed) ?? null;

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

/**
 * MAY THIS EDITOR BE IN THE WORKSPACE? The single predicate the layout lock
 * asks, and it is the CONJUNCTION of the two facts the server already gates
 * on separately — `complete` (the live steps, what `claimEditRequest`
 * refuses on) AND `acknowledged` (what `requireEditor` refuses on).
 *
 * ⛔ THE BUG THIS EXISTS TO CLOSE (QA editing-assignment-09). The lock used to
 * read `isEditorOnboardingComplete` ALONE. An APPROVED editor who had done all
 * three steps but never pressed confirm therefore satisfied the lock and was
 * let all the way in — and then `requireEditor` 403'd EVERY editor API under
 * them. They landed on "Dashboard failed (403)" beside a marketplace saying
 * "Could not load the marketplace" and a FABRICATED "6 OF 6 ACTIVE JOBS —
 * you're at the limit" strip (the board's at-capacity fetch-failure fallback),
 * holding one job, with nothing anywhere telling them a confirm button on
 * /editor/onboarding was all that stood in the way.
 *
 * ⚠️ THE FIX IS THIS DIRECTION, NOT THE OTHER ONE. Making `requireEditor` stop
 * reading the acknowledgement would also have made the two agree — by deleting
 * a gate. The acknowledgement is a read-and-confirm brief the editor owes
 * before their first job (lib/editor/provisioning.ts:
 * `completeEditorOnboarding` is *"the one write that clears the gate in
 * requireEditor"*), and the layout bounces to the very page that button is on.
 * Conjunction admits strictly fewer people and loses nothing.
 *
 * ⚠️ A MISSING `acknowledged` IS TREATED AS SATISFIED, mirroring
 * `editorOnboardingBlocks`'s "no profile is always allowed": a payload that
 * predates the field must not lock the roster out. In practice it cannot
 * reach here — `useEditorOnboardingRoadmap`'s shape guard requires the field
 * for `status: "ready"` — so this is the belt to that braces.
 */
export function editorWorkspaceOnboarded(
  roadmap: Pick<EditorOnboardingRoadmap, "complete" | "acknowledged">,
): boolean {
  return isEditorOnboardingComplete(roadmap) && roadmap.acknowledged !== false;
}
