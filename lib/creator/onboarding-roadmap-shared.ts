/**
 * Client-safe creator onboarding roadmap helpers (no Prisma / plan server deps).
 */
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";

export type CreatorOnboardingStepId =
  | "campaign"
  | "drive"
  | "accounts"
  | "plan"
  | "publish";

export type CreatorPlan = "FREE" | "PRO" | "MAX" | "ULTRA" | "ADMIN";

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
}

export function requiresDriveForPlan(plan: CreatorPlan, isTrialing: boolean): boolean {
  if (plan === "FREE" && !isTrialing) return false;
  return (
    plan === "PRO" ||
    plan === "MAX" ||
    plan === "ULTRA" ||
    plan === "ADMIN" ||
    isTrialing
  );
}

export function buildCreatorOnboardingRoadmap(
  signals: CreatorOnboardingSignals,
  effectivePlan: CreatorPlan = "FREE",
): CreatorOnboardingRoadmap {
  const driveDone = !signals.requiresDrive || signals.driveLinked;

  const steps: CreatorOnboardingStep[] = [
    {
      id: "campaign",
      title: "Set up your campaign",
      description: "Create a campaign or join your brand's program.",
      href: "/campaigns",
      completed: signals.campaignCount > 0,
      skipped: false,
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

const NAV_RULES: Record<string, CreatorOnboardingStepId> = {
  "/finances": "accounts",
  "/tools": "plan",
  // The accounts surface is gated on the "campaign" step exactly as the old
  // /accounts route was. The key is the FULL ACCOUNTS_SURFACE_PATH
  // ("/posts/create?accounts=1"), never the bare pathname: `isNavUnlocked`
  // does an EXACT string lookup, so keying on "/posts/create" would lock the
  // entire Auto Poster — the creator's landing page — behind the campaign
  // step. The rule must apply to the modal and nothing else.
  [ACCOUNTS_SURFACE_PATH]: "campaign",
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

export function isNavUnlocked(href: string, steps: CreatorOnboardingStep[]): boolean {
  const need = NAV_RULES[href];
  if (!need) return true;
  const step = steps.find((s) => s.id === need);
  if (!step) return true;
  return step.completed || step.skipped;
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
  const need = NAV_RULES[href];
  if (!need) return null;
  const step = steps.find((s) => s.id === need);
  if (!step || step.completed || step.skipped) return null;
  return `Locked — ${step.title} to unlock`;
}

export function isStepComplete(steps: CreatorOnboardingStep[], id: CreatorOnboardingStepId): boolean {
  const step = steps.find((s) => s.id === id);
  return step ? step.completed || step.skipped : false;
}
