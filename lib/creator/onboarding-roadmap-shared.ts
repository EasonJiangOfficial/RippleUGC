/**
 * Client-safe creator onboarding roadmap helpers (no Prisma / plan server deps).
 */
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import {
  PARTNER_CALL_STEP_TITLE,
  PARTNER_CALL_SURFACE_PATH,
} from "@/lib/creator/partner-call";

/**
 * Where the Discord connection card is mounted. Declared here rather than
 * imported from `lib/discord/link-status.ts` because that module owns the
 * OAuth START path (an API route), and the two are not interchangeable: one is
 * a page a creator can land on, the other immediately redirects to
 * discord.com. Both point at the same feature; only this one is a destination.
 */
export const DISCORD_SETTINGS_PATH = "/settings";

export type CreatorOnboardingStepId =
  // Owner directive 2026-08-08: "when they create a new account, force them to
  // join the discord". FIRST because that is when they said it happens. It is
  // SKIPPED whenever the Discord link is not configured on this deployment —
  // see the note on `discordLinkConfigured` below; a required step nobody can
  // complete is a locked-out user, and today NO environment configures it.
  | "discord"
  | "campaign"
  // Owner directive 2026-08-08: a PRO/MAX creator's posts are published BY A
  // HUMAN (lib/plan/publish-routing.ts → EXTERNAL_HANDOFF), so a partner has
  // to get logged into their accounts first. Ordered immediately after
  // "campaign" because the owner tied it to campaign creation ("whenever a
  // person makes a new campaign"). SKIPPED for the auto-publishing tiers and
  // whenever no booking URL is configured. See lib/creator/partner-call.ts.
  | "partner-call"
  | "drive"
  | "accounts"
  | "plan"
  | "publish";

// Aliased to the ONE canonical union (lib/plan-tiers.ts) — this used to be a
// third hand-written copy of the Prisma enum. `import type` only, so this module
// stays client-safe with no Prisma/plan server deps.
//
// ⚠️ The comment this replaces claimed "LITE inherits the paid-tier path" in
// `requiresDriveForPlan`. That was WRONG — LITE matches none of that function's
// branches and falls through to `false`. The behaviour is nonetheless correct
// (see the note on `requiresDriveForPlan`); only the comment was.
export type CreatorPlan = import("@/lib/plan-tiers").PlanTier;

export interface CreatorOnboardingStep {
  id: CreatorOnboardingStepId;
  title: string;
  description: string;
  href: string;
  completed: boolean;
  skipped: boolean;
}

export interface CreatorOnboardingRoadmap {
  steps: CreatorOnboardingStep[];
  trail: Array<{ status: "done" | "upcoming"; completed: boolean }>;
  done: number;
  total: number;
  pct: number;
  nextStep: CreatorOnboardingStep | null;
  focusMode: boolean;
  requiresDrive: boolean;
  driveLinked: boolean;
  effectivePlan: CreatorPlan;
}

export interface CreatorOnboardingSignals {
  campaignCount: number;
  driveLinked: boolean;
  accountCount: number;
  plannedPostCount: number;
  publishedPostCount: number;
  requiresDrive: boolean;

  // ── The two 2026-08-08 gates ───────────────────────────────────────────────
  //
  // Both are OPTIONAL, and both default to the SKIPPING value. That is a
  // safety property, not laziness: every one of these signals answers "is this
  // gate even configured on this deployment?", and an ABSENT answer must mean
  // "no gate", never "blocked". A caller that forgets to pass them (an older
  // fixture, a harness, a partial mock) gets today's five-step roadmap
  // unchanged rather than a creator wedged behind a step the caller never
  // knew existed.

  /**
   * The per-user Discord identity link is startable on this deployment
   * (`isDiscordLinkConfigured()` — DISCORD_CLIENT_ID + NEXTAUTH_SECRET).
   * FALSE ⇒ the "discord" step is skipped entirely. It is false in every
   * environment today, which is exactly why this flag exists.
   */
  discordLinkConfigured?: boolean;
  /** `User.discordUserId` is set. */
  discordLinked?: boolean;

  /**
   * This creator's plan hands off to a human AND a booking URL is configured
   * (`resolvePartnerCallState().required`). FALSE ⇒ the "partner-call" step is
   * skipped entirely.
   */
  partnerCallRequired?: boolean;
  /**
   * The partner-call gate is satisfied — by the SELF-ATTESTED marker, or
   * because live connected accounts already exist. Computed by
   * `resolvePartnerCallState` so the "already set up" escape hatch lives in
   * one place; see that function for why it must exist.
   */
  partnerCallSatisfied?: boolean;
}

/**
 * Does this creator's roadmap include the "link Google Drive" step?
 *
 * LITE resolves to FALSE, and that is DELIBERATE, not an oversight. The Drive
 * batch-import routes (`/api/videos/from-drive-batch`, `/from-drive-folder`,
 * `/api/drive/folders`, `POST /api/campaigns/[id]/drive-watch`) are all behind
 * `requireProUser()`, whose tier set is PRO|MAX|ADMIN — LITE is not in it.
 * Putting a Drive step on a LITE roadmap would send the creator to a feature
 * their plan cannot use and the API would 403.
 *
 * LITE is listed explicitly below rather than left to fall through the `return`,
 * so this stays a decision a reader can see instead of an accident of which
 * tiers happen to be enumerated.
 */
export function requiresDriveForPlan(plan: CreatorPlan, isTrialing: boolean): boolean {
  if (plan === "FREE" && !isTrialing) return false;
  // LITE cannot reach any Drive route (all are requireProUser / PRO+).
  if (plan === "LITE" && !isTrialing) return false;
  return (
    plan === "PRO" || plan === "MAX" || plan === "ADMIN" || isTrialing
  );
}

export function buildCreatorOnboardingRoadmap(
  signals: CreatorOnboardingSignals,
  effectivePlan: CreatorPlan = "FREE",
): CreatorOnboardingRoadmap {
  const driveDone = !signals.requiresDrive || signals.driveLinked;

  const steps: CreatorOnboardingStep[] = [
    {
      id: "discord",
      title: "Join the Ripple Discord",
      description:
        "Connect Discord and we open your private support and editing channels.",
      // The Discord card lives at the top of /settings — see
      // components/settings/DiscordConnectionCard.tsx, which explains why the
      // OAuth callback made that the only sane home. Deliberately NOT
      // DISCORD_LINK_START_PATH: that is an API route that 302s to
      // discord.com, so a creator who arrived by mistake would be thrown at a
      // consent screen with no context and no way back.
      href: DISCORD_SETTINGS_PATH,
      completed: signals.discordLinked === true,
      // Not configured ⇒ not a step. See the signal's docblock.
      skipped: signals.discordLinkConfigured !== true,
    },
    {
      id: "campaign",
      title: "Set up your campaign",
      description: "Create a campaign or join your brand's program.",
      href: "/campaigns",
      completed: signals.campaignCount > 0,
      skipped: false,
    },
    {
      id: "partner-call",
      title: PARTNER_CALL_STEP_TITLE,
      description:
        "On your plan a Ripple partner posts for you, so they need to attach your accounts on a call.",
      href: PARTNER_CALL_SURFACE_PATH,
      completed: signals.partnerCallSatisfied === true,
      // Wrong plan, or no booking URL configured ⇒ not a step.
      skipped: signals.partnerCallRequired !== true,
    },
    {
      id: "drive",
      // Renamed from "Connect Google Drive" (owner directive 2026-07-22):
      // PR #924 already renamed the Auto Poster's own CTA to "Connect
      // posting source" since Google Drive is one posting-source type among
      // several — this checklist copy was stale.
      title: "Connect posting source",
      description: "Ripple watches a folder and fills your planner automatically.",
      href: "/posts/create",
      completed: driveDone,
      skipped: !signals.requiresDrive,
    },
    {
      id: "accounts",
      title: "Connect your accounts",
      description: "Link Instagram or TikTok so posts can go live.",
      // The standalone /accounts route is gone (Auto Poster redesign, D5) —
      // this step now deep-links to the Auto Poster with the accounts modal
      // open. The href is ALSO the NAV_RULES key below, so the two must stay
      // the same string.
      href: ACCOUNTS_SURFACE_PATH,
      completed: signals.accountCount > 0,
      skipped: false,
    },
    {
      id: "plan",
      // This step completes the moment a planner row exists for you — not
      // once you've actually added captions or scheduled anything (that's
      // ensure-daily-rows.ts auto-filling empty shells the first time you
      // open the planner). Copy describes THAT, not a promise about content.
      title: "Open your planner",
      description: "Visit the planner — Ripple lines up your first few days automatically.",
      href: "/posts/create",
      completed: signals.plannedPostCount > 0,
      skipped: false,
    },
    {
      id: "publish",
      title: "Publish your first video",
      description: "Your first post goes live.",
      href: "/posts/create",
      completed: signals.publishedPostCount > 0,
      skipped: false,
    },
  ];

  const countable = steps.filter((s) => !s.skipped);
  const done = countable.filter((s) => s.completed).length;
  const total = countable.length;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const trail = countable.map((s) => ({
    status: s.completed ? ("done" as const) : ("upcoming" as const),
    completed: s.completed,
  }));
  const nextStep = steps.find((s) => !s.skipped && !s.completed) ?? null;
  // Owner directive 2026-07-17: focus mode now clears at the same point the
  // four plan-gated nav tabs unlock (#890/#891) — the PLAN step, not publish.
  // Reuse the "plan" step's own completed flag (built above from
  // `signals.plannedPostCount > 0`) rather than inventing a second predicate.
  const planDone = steps.find((s) => s.id === "plan")?.completed ?? false;

  return {
    steps,
    trail,
    done,
    total,
    pct,
    nextStep,
    focusMode: !planDone,
    requiresDrive: signals.requiresDrive,
    driveLinked: signals.driveLinked,
    effectivePlan,
  };
}

/**
 * Route → the step(s) that must be complete before it opens.
 *
 * The value became a LIST (2026-08-08) so one route can wait on more than one
 * step. The accounts surface is the case that forced it: it was already gated
 * on "campaign", and the partner call has to gate the SAME surface without
 * replacing that rule — the partner call is an ADDITIONAL prerequisite, not a
 * substitute, and rewriting the entry as `"partner-call"` would have quietly
 * DELETED the campaign gate. A bare id is still accepted (and is still what
 * every other route uses) so the eight untouched rules read exactly as before.
 *
 * ORDER IS MEANINGFUL: `navLockStep` returns the FIRST unmet step, so the
 * creator is told about the earliest thing they can act on rather than the
 * last one in the list.
 */
const NAV_RULES: Record<string, CreatorOnboardingStepId | readonly CreatorOnboardingStepId[]> = {
  "/finances": "accounts",
  "/tools": "plan",
  // The accounts surface is gated on the "campaign" step exactly as the old
  // /accounts route was. The key is the FULL ACCOUNTS_SURFACE_PATH
  // ("/posts/create?accounts=1"), never the bare pathname: `isNavUnlocked`
  // does an EXACT string lookup, so keying on "/posts/create" would lock the
  // entire Auto Poster — the creator's landing page — behind the campaign
  // step. The rule must apply to the modal and nothing else.
  //
  // TWO prerequisites since 2026-08-08. The campaign rule is untouched; the
  // partner call is stacked on top of it, and ONLY bites when
  // `partnerCallRequired` is true (a handoff plan with a booking URL
  // configured) — for every other creator the step is `skipped`, which
  // `stepSatisfied` treats as satisfied, so this reads exactly as it did.
  //
  // WHY THIS SURFACE AND NOTHING ELSE: attaching the creator's social accounts
  // is literally what the call is for. It is also the only thing in the
  // product that genuinely cannot proceed without the partner. Gating the app,
  // the planner, or the composer would strand a paying creator behind a human
  // answering a calendar invite.
  [ACCOUNTS_SURFACE_PATH]: ["campaign", "partner-call"],
  "/inspiration": "plan",
  "/dashboard/portfolio": "plan",
  "/referrals": "plan",
  // AI Video Feedback is fully disabled (UI cleanup batch 2 — see
  // app/video-feedback/page.tsx, which unconditionally redirects to
  // /posts/create before any lock check runs). This entry currently governs
  // nothing live: no guard reads it and no nav item links here. Kept
  // (not deleted) so the plan-gate wiring doesn't need to be reinvented when
  // the feature — and its guard, currently commented out in page.tsx — comes
  // back.
  "/video-feedback": "plan",
  // Owner directive 2026-07-22: the sidebar's "Analytics" item (href
  // /dashboard) greys out + locks in lockstep with the SAME "plan" step
  // that already gates Referrals — this is also exactly the condition
  // `focusMode`/`gated` uses to show the /dashboard page's own "Complete
  // your roadmap … to unlock your full dashboard" header, so the nav item
  // and the page it points to now unlock at the same moment.
  "/dashboard": "plan",
};

/** A step counts as satisfied when it is done OR not applicable. */
function stepSatisfied(step: CreatorOnboardingStep): boolean {
  return step.completed || step.skipped;
}

/**
 * THE ONE READER OF `NAV_RULES` — the FIRST unmet prerequisite for a route, or
 * null when the route is open.
 *
 * `isNavUnlocked`, `navLockReason` and the accounts modal's locked panel all
 * delegate here, so a route can never be "locked" by one of them and "open" by
 * another, and the copy a creator reads can never name a different step from
 * the one actually blocking them. That mattered the moment a route grew a
 * SECOND prerequisite: the modal used to hardcode "set up a campaign first",
 * which became a lie for anyone held by the partner call instead.
 *
 * FAILS OPEN, exactly as before: no rule, or a required step that is not in
 * `steps` at all (the roadmap has not loaded yet), means unlocked. A lock must
 * never flash on a legitimate user because a fetch was slow.
 */
export function navLockStep(
  href: string,
  steps: CreatorOnboardingStep[],
): CreatorOnboardingStep | null {
  const need = NAV_RULES[href];
  if (!need) return null;
  const required = typeof need === "string" ? [need] : need;
  for (const id of required) {
    const step = steps.find((s) => s.id === id);
    // Missing step ⇒ fail open for THAT prerequisite, and keep checking the
    // rest: a half-loaded roadmap must not become a lock, but a prerequisite
    // that IS present and unmet must still be honoured.
    if (step && !stepSatisfied(step)) return step;
  }
  return null;
}

export function isNavUnlocked(href: string, steps: CreatorOnboardingStep[]): boolean {
  return navLockStep(href, steps) === null;
}

/**
 * Human copy for a locked nav item — the single source of truth for WHY a
 * route is gated, derived from NAV_RULES + the required step's title. Null
 * means the route is unlocked (or ungated / the required step can't be
 * found, mirroring `isNavUnlocked`'s fail-open behavior). Callers should
 * treat a non-null result as "this item is locked" rather than maintaining
 * a parallel locked check — there is exactly one rule table (NAV_RULES) and
 * exactly one place that reads it for both the boolean and the copy.
 */
export function navLockReason(href: string, steps: CreatorOnboardingStep[]): string | null {
  const step = navLockStep(href, steps);
  return step === null ? null : `Locked — ${step.title} to unlock`;
}

export function isStepComplete(steps: CreatorOnboardingStep[], id: CreatorOnboardingStepId): boolean {
  const step = steps.find((s) => s.id === id);
  return step ? step.completed || step.skipped : false;
}
