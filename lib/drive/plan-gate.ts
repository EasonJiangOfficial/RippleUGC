/**
 * Drive-watch OWNER-PLAN re-check (fail-closed) for the worker poller.
 *
 * THE HOLE THIS CLOSES
 * ────────────────────
 * Google-Drive folder auto-import ("drive-watch") gates the owner's plan ONLY
 * at watch CREATION — `requireSoftwareFeatureUser` in the POST/PATCH route
 * (app/api/campaigns/[id]/drive-watch/route.ts). The worker poller
 * (worker/index.ts `processDriveWatchFolder`) NEVER re-checks the owner's plan,
 * so a folder provisioned during a trial keeps auto-importing posts FOREVER
 * after the trial (or paid plan) lapses to FREE. There is no demote-on-lapse
 * analog for the regular tiers (managed creators have `demoteUltraDriveFolders`;
 * PRO/MAX
 * trials have nothing), and a FREE user never hits a reconcile path that would
 * stop it.
 *
 * THE GATE
 * ────────
 * Before importing a watched folder, resolve the owning user's EFFECTIVE plan
 * (the same {@link effectivePlan} concept every other gate keys off — an active
 * trial counts, an expired one lapses to FREE). If the effective plan no longer
 * meets the requirement that gated CREATION ({@link SOFTWARE_FEATURE_PLANS},
 * i.e. the exact set `requireSoftwareFeatureUser` enforces), FAIL CLOSED: skip
 * the import for this tick and return a structured skip reason the caller LOGS
 * so ops can see why imports stopped.
 *
 * ⚠️ 2026-08-15 — THIS SET WIDENED TO INCLUDE LITE, IN LOCKSTEP WITH THE ROUTE.
 * Drive batch import became a LITE feature (owner: "give LITE everything except
 * boosted"), and both ends had to move in the same commit or the poller would
 * pause, on its very next tick, a folder the route had just let a LITE creator
 * create — auto-import that silently never runs, with only a log line to show
 * for it. If you ever narrow one of these two, narrow both.
 *
 * This is PURELY a pause — the watch row is left completely intact (no delete,
 * no column mutation), so a re-upgrade resumes imports on the very next tick
 * with no reprovisioning.
 *
 * FAIL-CLOSED on an unresolvable owner: a null/absent user (deleted mid-flight)
 * resolves to `owner-missing` → skip. This helper is PURE (no DB access), so a
 * transient DB error while LOADING the owner still propagates from the caller's
 * query exactly as today — it never becomes a silent skip here.
 *
 * MANAGED CREATORS are untouched by this gate, but the reason CHANGED with spec
 * Q17 and the difference matters. It used to be that `effectivePlan` passed
 * ULTRA through as-is (operator-granted, never trial-downgraded), so an Ultra
 * creator was structurally incapable of lapsing here. That tier is gone: a
 * managed creator now holds PRO or MAX like anyone else, and a MAX creator whose
 * TRIAL lapses DOES resolve to FREE and WILL be paused by this gate. That is the
 * correct behaviour (an unpaid account should not auto-import), but it is a real
 * behavioural difference from the old tier, so it is stated rather than implied.
 *
 * The separate roster-departure raw-footage remediation
 * (`demoteUltraDriveFolders`) is complementary and unaffected.
 */
import { driveWatchFolderLabel } from "@/lib/drive/va-working-hours";
import {
  effectivePlan,
  isSoftwareFeaturePlan,
  type EffectivePlanUser,
  type Plan,
} from "@/lib/plan";
// From the worker-safe leaf module directly (not `@/lib/plan`, which pulls in
// next/next-auth) — `isTrialFunded` is pure and dependency-free, same as the
// rest of this file.
import { isTrialFunded } from "@/lib/trial-gate";

/**
 * The owner fields the gate needs. `plan` is widened to `string` (not the `Plan`
 * union) so the worker's `driveWatchFolder.findMany(... user: { select })` row —
 * where Prisma types the plan column as a plain string — passes straight in with
 * no cast. `effectivePlan` only ever string-compares the value, and the same
 * `as EffectivePlanUser` narrowing lib/plan.ts itself uses is applied internally.
 */
export interface DriveWatchPlanOwner {
  plan: string;
  trialEndsAt: Date | null;
  stripeSubscriptionId: string | null;
  trialDecisionMade: boolean;
}

/** Why the poller paused auto-import for a folder on the OWNER-PLAN check. */
export type DriveWatchPlanSkipReason =
  | "plan-lapsed"
  | "owner-missing"
  // ⚠️ ADDED 2026-08-14. An ACTIVE trial resolves to MAX (`isSoftwareFeaturePlan`
  // is still true) but Drive batch import is not one of the trial's three
  // capabilities (auto-posting, auto-warmup, auto-editing) — see
  // lib/plan-entitlement.ts#isSoftwareFeatureEligible. Distinct from
  // "plan-lapsed" because the plan has NOT lapsed here; the trial simply never
  // included this feature.
  | "trial-not-entitled";

/**
 * The decision for one watched folder's owner. On `allowed`, `plan` is the
 * resolved effective plan (a {@link SOFTWARE_FEATURE_PLANS} member). On skip,
 * `plan` is the resolved effective plan for `plan-lapsed`, or `null` when the
 * owner was unresolvable.
 */
export type DriveWatchPlanDecision =
  | { allowed: true; plan: Plan }
  | { allowed: false; reason: DriveWatchPlanSkipReason; plan: Plan | null };

/**
 * Decide whether the drive-watch poller may import for a folder owned by
 * `user`. Fail-closed: an absent owner is `owner-missing`; an effective plan
 * outside {@link SOFTWARE_FEATURE_PLANS} is `plan-lapsed`.
 *
 * Pure — never touches the DB. The caller must pass the already-loaded owner
 * (with {@link EFFECTIVE_PLAN_SELECT} fields) or `null` when the relation is
 * absent, so a real DB failure surfaces at the load site, not here.
 */
export function evaluateDriveWatchPlan(
  user: DriveWatchPlanOwner | null | undefined,
): DriveWatchPlanDecision {
  if (!user) return { allowed: false, reason: "owner-missing", plan: null };
  const plan = effectivePlan(user as EffectivePlanUser);
  if (!isSoftwareFeaturePlan(plan)) {
    return { allowed: false, reason: "plan-lapsed", plan };
  }
  // A trial-funded MAX (see the header) genuinely meets the tier check above
  // but was never entitled to Drive batch import — pause it distinctly from a
  // lapsed plan.
  if (isTrialFunded(user as EffectivePlanUser)) {
    return { allowed: false, reason: "trial-not-entitled", plan };
  }
  return { allowed: true, plan };
}

/** Identifying fields for the structured skip log line. */
export interface DriveWatchPlanSkipFolder {
  id: string;
  userId: string;
  folderName: string | null;
  folderId: string;
}

/**
 * Structured, greppable one-line skip message the poller LOGS when
 * {@link evaluateDriveWatchPlan} pauses a folder. Names the folder (by
 * name-or-id, never a blank `[]`), the owning user, the resolved effective
 * plan, and the reason — and states that the watch is left intact so a
 * re-upgrade resumes imports. Kept here (not inline in the worker) so the exact
 * text is unit-testable and cannot drift from the decision.
 */
export function driveWatchPlanSkipMessage(
  folder: DriveWatchPlanSkipFolder,
  decision: Extract<DriveWatchPlanDecision, { allowed: false }>,
): string {
  const label = driveWatchFolderLabel(folder);
  const planText = decision.plan ?? "unknown";
  const cause =
    decision.reason === "owner-missing"
      ? "owner could not be resolved (user deleted/missing)"
      : decision.reason === "trial-not-entitled"
        ? `owner's effective plan ${planText} is trial-funded — Drive batch import is not part of the five-video trial (auto-posting, auto-warmup, auto-editing only)`
        : `owner's effective plan ${planText} is no longer a paid plan`;
  return `drive-watch folder "${label}" (row ${folder.id}, user ${folder.userId}) — auto-import paused (fail-closed): ${cause} [reason: ${decision.reason}]. Watch left intact; a re-upgrade resumes imports with no reprovisioning.`;
}
