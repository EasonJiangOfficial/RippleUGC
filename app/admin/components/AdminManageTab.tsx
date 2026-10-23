"use client";
import {
  TRIAL_FREE_POSTS,
  TRIAL_TOTAL_DAYS,
  trialDaysLeft,
  trialDaysSentence,
} from "@/app/trial-copy";
import { TRIAL_CREDIT_GRANT } from "@/lib/credits/trial-grant";
import { RippleLoader } from "@/components/shadcn/ripple-loader";

import { motion } from "framer-motion";
import { Card } from "@/components/shadcn/card";
import { Badge } from "@/components/ui/Badge";
import { AffiliationTag } from "@/components/ui/AffiliationTag";
import { COMMUNITY_ORG_TYPE } from "@/lib/community/constants";
import { useState } from "react";
import { Users, Building2, Users2, Trash2, LogIn, RotateCcw, MailCheck } from "lucide-react";
import type { AdminStats } from "./AdminUI";
import { AdminPlanControl } from "./AdminPlanControl";
import CreateOrgCard from "./CreateOrgCard";
import { AdminPersonSheet } from "./AdminPersonSheet";
import type { CreateOrgForm } from "./createOrgForm";

// ─── Props ──────────────────────────────────────────────────────────────────

interface AdminManageTabProps {
  stats: AdminStats | null;
  deletingId: string | null;
  togglingPlanId: string | null;
  togglingAdminRoleId: string | null;
  togglingOpsAlertsId: string | null;
  togglingOnboardingId: string | null;
  currentUserId: string | null;
  /** Account currently being entered via "Log in as" (spinner state). */
  loginAsId: string | null;
  /** Start a full act-as impersonation session for this account. */
  onLoginAs: (id: string) => void;
  onDeleteBrand: (id: string) => void;
  onDeleteUser: (id: string) => void;
  /** Undo a false-positive anti-trial-recycle drop (restore MAX trial + clear fingerprints). */
  onRestoreTrial: (id: string) => void;
  /**
   * Set this row's plan to an explicitly chosen tier. ⛳ REPLACED
   * `onTogglePlan(userId, currentPlan)` — a cycle, whose order lived in four
   * places that disagreed and none of which contained LITE. The destination is
   * named by the caller now, so there is no order left to state or to drift.
   */
  onSetPlan: (
    userId: string,
    currentPlan: string,
    newPlan: string,
    userLabel: string,
  ) => void;
  onToggleAdminRole: (userId: string, currentRole: string) => void;
  onToggleOpsAlerts: (userId: string, enabled: boolean) => void;
  onToggleOnboarding: (userId: string, currentValue: boolean) => void;
  onSetTrialDays: (userId: string, days: number) => void;
  onCreateBrand: (
    form: CreateOrgForm,
  ) => Promise<{ success: boolean; error?: string; brandName?: string }>;
  onLoadStats: () => void;
  /**
   * Does this admin hold `manage.destructive`? The two Create cards POST to
   * `/api/admin/brands`, which is gated on that action — so a scoped admin
   * with `page:manage` alone was shown two buttons that could only ever 403.
   * Defaults to `true`: a full admin and every existing caller are unchanged.
   */
  canCreateOrg?: boolean;
  /** Same grant as the existing credit balance/ledger route. */
  canReviewCredits?: boolean;
}

// ─── Component ──────────────────────────────────────────────────────────────

export default function AdminManageTab({
  stats,
  deletingId,
  togglingPlanId,
  togglingAdminRoleId,
  togglingOpsAlertsId,
  togglingOnboardingId,
  currentUserId,
  loginAsId,
  onLoginAs,
  onDeleteBrand,
  onDeleteUser,
  onRestoreTrial,
  onSetPlan,
  onToggleAdminRole,
  onToggleOpsAlerts,
  onToggleOnboarding,
  onSetTrialDays,
  onCreateBrand,
  onLoadStats,
  canCreateOrg = true,
  canReviewCredits = true,
}: AdminManageTabProps) {
  /** Which creator's credit panel is open, if any. One at a time — an
   *  operator adjusting money should be looking at one account. */
  const [profilePerson, setProfilePerson] = useState<{ id: string; name: string | null; email: string } | null>(null);
  const [openAccountId, setOpenAccountId] = useState<string | null>(null);

  /**
   * Mark an account's email verified by hand — THE support escape hatch.
   * Login refuses an unverified account and /support needs a session they
   * cannot get, so a verification mail lost to a spam folder used to be an
   * unrecoverable account with no human able to help.
   *
   * Self-contained (own fetch, no prop drilling) like AdminUserCreditsPanel
   * next to it: the parent page holds a dozen handlers already and this one
   * needs nothing from it.
   */
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const handleVerifyEmail = async (id: string, who: string) => {
    if (
      !confirm(
        `Mark ${who}'s email as VERIFIED?\n\nOnly do this once you have confirmed they own the address (support ticket, reply from the address, etc.). It lets them sign in immediately.`,
      )
    )
      return;
    setVerifyingId(id);
    try {
      const res = await fetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: id, action: "verify-email" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        alert(data.error ?? "Failed to verify email");
        return;
      }
      alert(
        data.alreadyVerified
          ? "That email was already verified — nothing changed."
          : "Email marked verified. They can sign in now.",
      );
    } catch {
      alert("Failed to verify email");
    } finally {
      setVerifyingId(null);
    }
  };

  return (
    <motion.div
      key="manage"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      className="space-y-6"
    >
      {/* ── Create Brand Account / Create Community ───────────── */}
      {/* Two separate cards: a regular BRAND and a metrics-only COMMUNITY.
          The card IS the choice — no in-form account-type selector. Each
          posts to the existing create API with its orgType baked in.
          Same-row grid (was stacked full-height rows, leaving a huge empty
          right half on wide viewports) — 1 column on mobile, 2 on md+, equal
          heights via the grid's default row-stretch. */}
      {canCreateOrg && (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2" data-testid="create-account-row">
          <CreateOrgCard orgType="BRAND" onCreateBrand={onCreateBrand} onLoadStats={onLoadStats} />
          <CreateOrgCard orgType={COMMUNITY_ORG_TYPE} onCreateBrand={onCreateBrand} onLoadStats={onLoadStats} />
        </div>
      )}

      {/* ── Brand / Community Lists ───────────────────────────── */}
      {stats && stats.brands.brandList.length > 0 && (() => {
        // Split the single list into Communities (orgType=COMMUNITY) and
        // Brands (everything else) so each type gets its own labelled section.
        const communities = stats.brands.brandList.filter((b) => b.orgType === COMMUNITY_ORG_TYPE);
        const brandsOnly = stats.brands.brandList.filter((b) => b.orgType !== COMMUNITY_ORG_TYPE);

        const renderRow = (b: AdminStats["brands"]["brandList"][number]) => {
          const community = b.orgType === COMMUNITY_ORG_TYPE;
          return (
            <div key={b.id} className="flex items-center justify-between p-3 rounded-lg border border-themed hover:bg-[var(--surface-hover)] transition-colors">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-medium text-themed">{b.brandName || "Unnamed"}</span>
                  <Badge variant="default">
                    {community ? "Community" : "Brand"}
                  </Badge>
                  <span className="text-xs text-themed-dim"><span className="font-mono tabular-nums">{b.campaignCount}</span> UGC deal{b.campaignCount !== 1 ? "s" : ""}</span>
                </div>
                <span className="text-xs text-themed-dim">{b.email}</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => onLoginAs(b.id)}
                  disabled={
                    loginAsId !== null ||
                    b.adminRole === "ADMIN" ||
                    b.id === currentUserId
                  }
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[var(--color-primary)] hover:text-[color-mix(in_srgb,var(--color-primary)_78%,var(--foreground))] hover:bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  title={
                    b.id === currentUserId
                      ? "This is your own account"
                      : b.adminRole === "ADMIN"
                        ? "Admins cannot impersonate other admins"
                        : `Log in as this ${community ? "community" : "brand"} (full impersonation, audited)`
                  }
                >
                  {loginAsId === b.id ? <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} /> : <LogIn className="w-3.5 h-3.5" />}
                  Log in as
                </button>
                <button
                  onClick={() => onToggleOnboarding(b.id, b.onboardingCompleted)}
                  disabled={togglingOnboardingId === b.id}
                  className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                    b.onboardingCompleted ? "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]" : "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]"
                  }`}
                  title={`Onboarding ${b.onboardingCompleted ? "completed" : "not completed"}. Click to ${b.onboardingCompleted ? "reset" : "mark complete"}`}
                >
                  {togglingOnboardingId === b.id ? "..." : b.onboardingCompleted ? "Onboarded" : "Onboarding"}
                </button>
                <button
                  onClick={() => onDeleteBrand(b.id)}
                  disabled={deletingId === b.id}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[var(--color-danger)] hover:text-[color-mix(in_srgb,var(--color-danger)_78%,var(--foreground))] hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] text-xs font-medium transition-colors disabled:opacity-50"
                >
                  {deletingId === b.id ? <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={14} /> : <Trash2 className="w-3.5 h-3.5" />}
                  Delete
                </button>
              </div>
            </div>
          );
        };

        return (
          <>
            {brandsOnly.length > 0 && (
              <Card className="p-5">
                <h2 className="text-body-sm text-themed mb-4 flex items-center gap-2">
                  <Building2 className="h-4 w-4 text-themed-dim" />
                  Brands ({brandsOnly.length})
                </h2>
                <div className="space-y-3">{brandsOnly.map(renderRow)}</div>
              </Card>
            )}

            {communities.length > 0 && (
              <Card className="p-5">
                <h2 className="text-body-sm text-themed mb-4 flex items-center gap-2">
                  <Users2 className="h-4 w-4 text-themed-dim" />
                  Communities ({communities.length})
                </h2>
                <div className="space-y-3">{communities.map(renderRow)}</div>
              </Card>
            )}
          </>
        );
      })()}

      {/* ── Creator List ──────────────────────────────────────── */}
      {stats && stats.posts.allUsers.length > 0 && (
        <Card className="px-4 py-3">
          <h2 className="text-body-sm text-themed flex items-center gap-2 pb-2">
            <Users className="h-4 w-4 text-themed-dim" />
            Creators ({stats.posts.allUsers.length})
          </h2>
          <div className="divide-y divide-themed border-t border-themed">
            {stats.posts.allUsers.map((u) => {
              /**
               * ═══ WHAT THE TRIAL PILL SAYS ═══════════════════════════════
               * It used to render `u.trialPostsLeft` — "3 posts left" — as the
               * trial's STATE, and the owner's complaint was exactly that:
               * *"the trial time is 7 days so admin shouldnt be saying 5
               * posts"*.
               *
               * MEASURED, and the teeth already agree with him: `isTrialOver`
               * (lib/trial-gate.ts) is `trialEndsAt <= now` and NOTHING else,
               * `TRIAL_FREE_POSTS` denies nothing anywhere in the tree, and
               * trial posts ARE charged to credits like any other post. So the
               * pill was naming the one quantity that cannot end a trial while
               * hiding the clock that does.
               *
               * It shows both real bounds now: the DAYS that end it, and the
               * CREDITS that run out. `trialDaysLeft` is the shared derivation
               * (app/trial-copy.ts) — the sidebar rail draws the same number
               * from the same function, so the panel and the creator's own
               * screen cannot disagree.
               */
              const daysLeft = trialDaysLeft(u.trialEndsAt);
              const creditsLeft = u.trialCreditsRemaining;
              const trialState = u.trialUser
                ? `${trialDaysSentence(daysLeft)}` +
                  (creditsLeft === null
                    ? ""
                    : `, ${creditsLeft} credits remaining`)
                : u.planDisplay === "Trial over"
                  ? "trial over"
                  : "no trial";
              return (
              <div key={u.id}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5 hover:bg-[var(--surface-hover)] transition-colors">
                <div className="min-w-0 flex-1 basis-48">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm text-themed break-words">
                    {u.name || u.email}
                  </span>
                  {/* Affiliation badges — derived from org memberships/team
                      seats, NOT a stored account type. An account can hold
                      several at once (community leader + brand creator).
                      Rendered through the shared AffiliationTag chip, which
                      the consolidated creators hub reuses for creator tags. */}
                  {u.communities.length > 0 && (
                    <AffiliationTag
                      tone="deep"
                      title={`Community: ${u.communities.join(", ")}`}
                    >
                      Community
                    </AffiliationTag>
                  )}
                  {u.brands.length > 0 && (
                    <AffiliationTag
                      tone="accent"
                      title={`Brand: ${u.brands.join(", ")}`}
                    >
                      Brand
                    </AffiliationTag>
                  )}
                  {u.staff.length > 0 && (
                    <AffiliationTag
                      tone="warn"
                      title={`Staff (team seat) at: ${u.staff.join(", ")}`}
                    >
                      Staff
                    </AffiliationTag>
                  )}
                </div>
                <p className="text-xs text-themed-dim break-all">{u.email}</p>
                </div>
                <span className="text-xs text-themed-muted">{u.planDisplay} · {u.adminRole === "ADMIN" ? "Admin" : "User"} · {trialState} · {u.postCount} posts</span>
                {canReviewCredits && (
                  <button
                    onClick={() => setProfilePerson({ id: u.id, name: u.name, email: u.email })}
                    aria-label={`View profile for ${u.name || u.email}`}
                    aria-haspopup="dialog"
                    data-testid={`admin-credits-toggle-${u.id}`}
                    className="min-h-11 rounded-md px-3 text-xs font-medium text-[var(--color-primary)] hover:bg-[var(--surface-hover)]"
                  >View profile</button>
                )}
                <button
                  type="button"
                  aria-label={`Account actions for ${u.name || u.email}`}
                  aria-expanded={openAccountId === u.id}
                  onClick={() => setOpenAccountId(openAccountId === u.id ? null : u.id)}
                  className="min-h-11 rounded-md border border-themed px-3 text-xs text-themed hover:bg-[var(--surface-hover)]"
                >Account actions</button>
              </div>
              {openAccountId === u.id && (
              <div className="flex flex-wrap items-center gap-2 border-t border-themed py-2.5">
                {/* ⛳ The shared selector. This was a cycle BUTTON whose colour
                    ternary had no LITE case (so LITE rendered in the grey
                    "unknown" style) and whose tooltip promised the even older
                    FREE→PRO→ADMIN order while the handler ran
                    FREE→PRO→MAX→ADMIN — see AdminPlanControl.tsx for why both
                    are gone. The TRIAL label moved to the pill on the right,
                    which shows the trial's real state (days + credits) rather
                    than overwriting the tier the operator is trying to read. */}
                <AdminPlanControl
                  plan={u.plan}
                  displayPlan={u.planDisplay}
                  userId={u.id}
                  userLabel={u.name || u.email}
                  busy={togglingPlanId === u.id}
                  hasRealSubscription={u.hasRealSubscription}
                  onSelect={(next) =>
                    onSetPlan(u.id, u.plan, next, u.name || u.email)
                  }
                />

                {u.adminRole === "ADMIN" && (
                  <label
                    className="flex items-center gap-1.5 text-xs text-themed-muted shrink-0"
                    title="Ops alert emails (system-health, capacity, anomaly)"
                  >
                    <input
                      type="checkbox"
                      checked={u.emailOnOpsAlerts}
                      disabled={togglingOpsAlertsId === u.id}
                      onChange={(e) => onToggleOpsAlerts(u.id, e.target.checked)}
                      aria-label={`Ops alert emails for ${u.email}`}
                      className="h-4 w-4 shrink-0 cursor-pointer accent-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-50"
                    />
                    <span className="hidden lg:inline">Ops alerts</span>
                  </label>
                )}

                <button
                  onClick={() => onToggleAdminRole(u.id, u.adminRole)}
                  disabled={togglingAdminRoleId === u.id}
                  className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                    u.adminRole === "ADMIN"
                      ? "bg-[var(--surface-secondary)] text-themed"
                      : "bg-[var(--surface-hover)] text-themed-dim"
                  }`}
                  title={`Admin role (platform permission, separate from plan). Click to flip ${u.adminRole} → ${u.adminRole === "ADMIN" ? "USER" : "ADMIN"}${u.id === currentUserId ? ". WARNING: this is YOUR account. Demoting locks you out of /admin." : ""}`}
                >
                  {togglingAdminRoleId === u.id ? "..." : u.adminRole === "ADMIN" ? "★ ADMIN" : "user"}
                </button>
                <button
                  onClick={() => {
                    /**
                     * ⛔ THE PREFILL USED TO BE THE POST COUNT, AND THIS FIELD
                     * IS DAYS. `String(u.trialPostsLeft ?? 1)` seeded the box
                     * with the number of posts remaining, and the value is sent
                     * to `trialDays` (app/api/admin/route.ts), which stamps
                     * `trialEndsAt = now + trialDays days`. So pressing Enter on
                     * a row whose pill read "3 posts left" granted a THREE-DAY
                     * trial instead of the seven the product promises — silently,
                     * with the default action, and short-changing the creator by
                     * more than half. Two different quantities shared one input.
                     *
                     * The prefill is the canonical trial length now. It is
                     * deliberately NOT "days remaining" either: this control
                     * GRANTS A FRESH TRIAL, so seeding it with what is left of
                     * the old one would short-change them the same way, just
                     * less obviously.
                     */
                    const input = prompt(
                      `Grant or revoke the free trial for ${u.name || u.email}\nCurrent: ${trialState}\n\nThis GRANTS A FRESH TRIAL of the number of DAYS you enter (the standard trial is ${TRIAL_TOTAL_DAYS} days). The trial ends on the clock and on nothing else. What the ${TRIAL_CREDIT_GRANT}-credit grant buys is roughly ${TRIAL_FREE_POSTS} edited-and-posted videos, but running out of credits does not end the trial and neither does posting. Enter a number of DAYS to grant, or 0 to REVOKE:`,
                      String(TRIAL_TOTAL_DAYS)
                    );
                    if (input === null) return;
                    const days = parseInt(input, 10);
                    if (isNaN(days) || days < 0) return;
                    onSetTrialDays(u.id, days);
                  }}
                  className={`px-1.5 py-0.5 rounded-full text-micro font-medium cursor-pointer hover:opacity-80 transition-opacity ${
                    u.trialUser ? "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]" : "bg-[var(--surface-hover)] text-themed-dim"
                  }`}
                  title={`Trial: ${trialState}. The trial ends on the clock (${TRIAL_TOTAL_DAYS} days) and on nothing else. Credits are what runs out, and running out does not end it. Click to grant a fresh trial or revoke this one.`}
                >
                  {u.trialUser ? (
                    <>
                      <span className="font-mono tabular-nums">{daysLeft}</span>
                      {daysLeft === 1 ? " day" : " days"} left
                      {creditsLeft !== null && (
                        <>
                          {" · "}
                          <span className="font-mono tabular-nums">{creditsLeft}</span>
                          {" cr"}
                        </>
                      )}
                    </>
                  ) : (
                    "Set trial"
                  )}
                </button>
                <button
                  onClick={() => onToggleOnboarding(u.id, u.onboardingCompleted)}
                  disabled={togglingOnboardingId === u.id}
                  className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-pointer hover:opacity-80 transition-opacity disabled:opacity-50 ${
                    u.onboardingCompleted ? "bg-[color-mix(in_srgb,var(--color-success)_12%,transparent)] text-[var(--color-success)]" : "bg-[color-mix(in_srgb,var(--color-warning)_12%,transparent)] text-[var(--color-warning)]"
                  }`}
                  title={`Onboarding ${u.onboardingCompleted ? "completed" : "not completed"}. Click to ${u.onboardingCompleted ? "reset" : "mark complete"}`}
                >
                  {togglingOnboardingId === u.id ? "..." : u.onboardingCompleted ? "Onboarded" : "Not onboarded"}
                </button>
                <button
                  onClick={() => onLoginAs(u.id)}
                  disabled={
                    loginAsId !== null ||
                    u.adminRole === "ADMIN" ||
                    u.id === currentUserId
                  }
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[var(--color-primary)] hover:text-[color-mix(in_srgb,var(--color-primary)_78%,var(--foreground))] hover:bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-xs font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  title={
                    u.id === currentUserId
                      ? "This is your own account"
                      : u.adminRole === "ADMIN"
                        ? "Admins cannot impersonate other admins"
                        : "Log in as this creator (full impersonation, audited)"
                  }
                >
                  {loginAsId === u.id ? <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} /> : <LogIn className="w-3 h-3" />}
                  Log in as
                </button>
                <button
                  onClick={() => handleVerifyEmail(u.id, u.name || u.email)}
                  disabled={verifyingId === u.id}
                  title="Mark this account's email verified by hand (support escape hatch for a verification email lost to spam). Confirm they own the address first."
                  data-testid={`admin-verify-email-${u.id}`}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[var(--color-primary)] hover:text-[color-mix(in_srgb,var(--color-primary)_78%,var(--foreground))] hover:bg-[color-mix(in_srgb,var(--color-primary)_20%,transparent)] text-xs font-medium transition-colors disabled:opacity-50"
                >
                  {verifyingId === u.id ? (
                    <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} />
                  ) : (
                    <MailCheck className="w-3 h-3" />
                  )}
                  Verify email
                </button>
                <button
                  onClick={() => onRestoreTrial(u.id)}
                  title="Undo a false-positive trial-recycle drop: restore this user's MAX trial and re-point their social fingerprints to them"
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[var(--color-success)] hover:text-[color-mix(in_srgb,var(--color-success)_78%,var(--foreground))] hover:bg-[color-mix(in_srgb,var(--color-success)_20%,transparent)] text-xs font-medium transition-colors"
                >
                  <RotateCcw className="w-3 h-3" />
                  Restore trial
                </button>
                <button
                  onClick={() => onDeleteUser(u.id)}
                  disabled={deletingId === u.id}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[var(--color-danger)] hover:text-[color-mix(in_srgb,var(--color-danger)_78%,var(--foreground))] hover:bg-[color-mix(in_srgb,var(--color-danger)_20%,transparent)] text-xs font-medium transition-colors disabled:opacity-50"
                >
                  {deletingId === u.id ? <RippleLoader variant="inline" hideLabel color="current" label="Loading" size={12} /> : <Trash2 className="w-3 h-3" />}
                  Delete
                </button>
              </div>
              )}
              </div>
              );
            })}
          </div>
        </Card>
      )}
      <AdminPersonSheet person={canReviewCredits ? profilePerson : null} view="creator" onClose={() => setProfilePerson(null)} />
    </motion.div>
  );
}
