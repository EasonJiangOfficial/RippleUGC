"use client";

/**
 * V1MigrationNotice — the in-app explanation owed to every user whose account
 * was moved from pre-V2 Ripple to V2.
 *
 * Mounted once in the authenticated app shell (components/layout/AppLayout.tsx)
 * BESIDE the other app-wide banners, so a migrated user meets it on the first
 * authenticated page they land on rather than on a settings page they may never
 * open. It renders for exactly one cohort and exactly once:
 * `migratedFromV1At != null AND v1NoticeDismissedAt == null`
 * (`shouldShowV1MigrationNotice`, lib/plan/v1-migration-notice.ts).
 *
 * ⚠️ THE COPY IS NOT IN THIS FILE. It is in `v1MigrationCopyFor(user)`, shared
 * with the email, so the two surfaces cannot drift apart. Trial cohort gets
 * the loss-and-trial deck. Payer cohort gets the reassurance deck.
 *
 * ⚠️ TWO EXPORTS ON PURPOSE. `V1MigrationNoticePanel` is PURE (a user in, markup
 * or null out) and is what the cohort tests render, so the gate is proven on the
 * rendered output rather than on a mocked fetch. `V1MigrationNotice` is the
 * container that talks to the network. The gate lives in the pure half, so the
 * container cannot accidentally hold a second, disagreeing opinion about who
 * sees this.
 *
 * DESIGN — matches `PlanRefusalNotice` / the sidebar `PlanNote` idiom rather
 * than inventing a register: a 1px hairline frame, flat fill, radius 0, a 2px
 * inset accent edge for weight. No shadow, no gradient, no blur. Both themes
 * come free because every value is a theme token.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import {
  V1_MIGRATION_PLANS_HREF,
  formatV1MigrationPlanLine,
  shouldShowV1MigrationNotice,
  v1MigrationCohort,
  v1MigrationCopyFor,
  type V1MigrationNoticeUser,
} from "@/lib/plan/v1-migration-notice";

const PROFILE_PATH = "/api/user/profile";

/** One titled block of lines. The sections are ordered losses-first by the deck. */
function Section({ title, lines }: { title: string; lines: readonly string[] }) {
  return (
    <div className="mt-4">
      <p className="text-micro font-medium uppercase tracking-[0.12em] text-themed-dim">
        {title}
      </p>
      <ul className="mt-1.5 space-y-1">
        {lines.map((line) => (
          <li
            key={line}
            className="text-body-sm leading-relaxed text-themed-muted"
          >
            {line}
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface V1MigrationNoticePanelProps {
  /** Null while the profile is still loading. Renders nothing either way. */
  readonly user: V1MigrationNoticeUser | null;
  readonly onDismiss?: () => void;
  readonly dismissing?: boolean;
}

/**
 * The gate and the render, with no I/O. Returns null for every user who is not
 * a migrated, non-dismissed legacy account.
 */
export function V1MigrationNoticePanel({
  user,
  onDismiss,
  dismissing = false,
}: V1MigrationNoticePanelProps) {
  if (!user || !shouldShowV1MigrationNotice(user)) return null;
  const copy = v1MigrationCopyFor(user);
  if (!copy) return null;

  return (
    <section
      data-testid="v1-migration-notice"
      data-cohort={v1MigrationCohort(user) ?? undefined}
      role="status"
      aria-labelledby="v1-migration-notice-heading"
      className="relative mb-6 border border-[var(--hairline)] bg-[var(--surface-secondary)] p-5 shadow-[inset_2px_0_0_var(--color-warning)] sm:p-6"
    >
      {/* ONE dismiss control, not two. A corner X plus a labelled "Dismiss"
          button are the same action wearing two hats: it puts two controls with
          the same accessible name in one region, which is ambiguous to a screen
          reader and to anyone querying by role. The labelled button in the
          action row wins because this notice is long-form copy a creator reads
          to the end, not a promo chip they swat away. */}
      <h2
        id="v1-migration-notice-heading"
        className="text-base font-medium text-themed"
      >
        {copy.heading}
      </h2>
      <p className="mt-2 max-w-[68ch] text-body-sm leading-relaxed text-themed-muted">
        {copy.intro}
      </p>

      {copy.lossesHeading && copy.losses && copy.losses.length > 0 ? (
        <Section title={copy.lossesHeading} lines={copy.losses} />
      ) : null}
      {copy.changedHeading && copy.changed && copy.changed.length > 0 ? (
        <Section title={copy.changedHeading} lines={copy.changed} />
      ) : null}
      <Section title={copy.keepsHeading} lines={copy.keeps} />
      {copy.trialHeading && copy.trial && copy.trial.length > 0 ? (
        <Section title={copy.trialHeading} lines={copy.trial} />
      ) : null}
      <Section
        title={copy.plansHeading}
        lines={copy.plans.map(formatV1MigrationPlanLine)}
      />
      <p className="mt-1.5 text-body-sm leading-relaxed text-themed-muted">
        {copy.plansFootnote}
      </p>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        {/* `<Link>` wrapping `<Button>` is the repo's idiom for a link that
            looks like a control (PlanRefusalNotice) — Button takes no `asChild`. */}
        <Link
          href={V1_MIGRATION_PLANS_HREF}
          data-testid="v1-migration-notice-see-plans"
        >
          <Button type="button" size="sm" variant="primary">
            {copy.seePlansLabel}
          </Button>
        </Link>
        {onDismiss ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onDismiss}
            isLoading={dismissing}
          >
            {copy.dismissLabel}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

/**
 * The container. Reads the two marker fields off `GET /api/user/profile` and
 * writes the dismissal back through the SAME route's PATCH, which is where the
 * `joinDiscordDismissed` dismissal already lives. No second endpoint was added
 * for one column.
 *
 * Fails CLOSED (renders nothing) on any fetch error, which is the opposite of
 * JoinDiscordCard's fail-open. A promo card shown twice is a nuisance; an
 * account-change notice shown to a user it did not happen to is a false alarm
 * about their billing.
 */
export function V1MigrationNotice() {
  const [user, setUser] = useState<V1MigrationNoticeUser | null>(null);
  const [dismissing, setDismissing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(PROFILE_PATH)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Partial<V1MigrationNoticeUser> | null) => {
        if (cancelled || !data) return;
        setUser({
          migratedFromV1At: data.migratedFromV1At ?? null,
          v1NoticeDismissedAt: data.v1NoticeDismissedAt ?? null,
          creatorTrialGrantedAt: data.creatorTrialGrantedAt ?? null,
          hasPaidSubscription: data.hasPaidSubscription === true,
        });
      })
      .catch(() => {
        // Fail closed. Nothing renders, and the next mount retries.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const dismiss = useCallback(() => {
    // Hide immediately. The PATCH is what makes it permanent and cross-device;
    // the local flip is only so the click feels instant.
    setDismissing(true);
    fetch(PROFILE_PATH, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ v1NoticeDismissed: true }),
    })
      .catch(() => {
        // Best effort. The notice stays hidden for this session either way and
        // the next GET re-attempts the reconciliation.
      })
      .finally(() => {
        setUser((prev) =>
          prev ? { ...prev, v1NoticeDismissedAt: new Date().toISOString() } : prev,
        );
        setDismissing(false);
      });
  }, []);

  return (
    <V1MigrationNoticePanel
      user={user}
      onDismiss={dismiss}
      dismissing={dismissing}
    />
  );
}
