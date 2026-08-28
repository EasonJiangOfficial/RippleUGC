"use client";

/**
 * The editor dashboard's "there is work waiting" alert.
 *
 * Owner: *"make it so that editors get allerts on their dashboard for new
 * jobs"*. Today an editor has to keep re-opening /editor/marketplace to notice a
 * job landed; this puts the answer on the page they already open.
 *
 * ═══ EVERY NUMBER HERE IS THE SERVER'S ═════════════════════════════════════
 * `openJobs` is an exact `count` through the marketplace scope predicate, and
 * `capacity` is the same count the claim gate enforces against. Nothing is
 * derived client-side from a capped list, because a page length rendered as a
 * total is a number this card could not back up.
 *
 * ═══ FOUR HONEST STATES, NOT ONE OPTIMISTIC ONE ════════════════════════════
 *   · NOT IN SCOPE (unapproved applicant, revoked editor, brand editor with no
 *     seat) → renders NOTHING. "0 open jobs" would imply they could claim one.
 *   · ZERO → says so plainly, and says whether it will email them.
 *   · AT THE 6-JOB CAP → reports the count but does NOT invite a claim they
 *     would be refused; it names the thing they must do instead (deliver one).
 *   · WORK WAITING → the count, and one link to the board.
 * It also renders nothing while loading or after a failed fetch: a dashboard
 * accent must not become a broken banner, and an unknown count is not zero.
 *
 * It does NOT send anything. The alert is a pull; the push half is the existing
 * in-app fan-out plus the near-real-time per-job email
 * (worker/editor-job-notify.ts). The toggle below and the one on
 * app/editor/settings/page.tsx read/write the SAME `emailOnNewJobs`
 * preference through the same `/api/editor/job-alerts` route, so they can
 * never disagree.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Inbox } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

interface JobAlert {
  inScope: boolean;
  openJobs: number;
  capacity: {
    activeClaims: number;
    maxActiveClaims: number;
    atCapacity: boolean;
  };
  emailOnNewJobs: boolean;
}

export function EditorJobAlertCard() {
  const t = useEditorT("jobs");
  const [alert, setAlert] = useState<JobAlert | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    fetch("/api/editor/job-alerts")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: JobAlert | null) => {
        if (active && d && typeof d.openJobs === "number") setAlert(d);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const toggleEmail = useCallback(
    async (next: boolean) => {
      setSaving(true);
      // Optimistic, then reconciled: a checkbox that lags a round trip reads as
      // broken. A rejected write puts the old value back.
      setAlert((a) => (a ? { ...a, emailOnNewJobs: next } : a));
      try {
        const res = await fetch("/api/editor/job-alerts", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ emailOnNewJobs: next }),
        });
        if (!res.ok) {
          setAlert((a) => (a ? { ...a, emailOnNewJobs: !next } : a));
        }
      } catch {
        setAlert((a) => (a ? { ...a, emailOnNewJobs: !next } : a));
      } finally {
        setSaving(false);
      }
    },
    [],
  );

  // Unknown, failed, or out of scope — say nothing rather than something wrong.
  if (!alert || !alert.inScope) return null;

  const { openJobs, capacity, emailOnNewJobs } = alert;
  const atCap = capacity.atCapacity;

  // ONE key per plural, not a suffixed "s": the plural of "job" is a different
  // word in these languages, not an English letter glued on the end.
  const headline =
    openJobs === 0
      ? t("alert.headline.none")
      : t(openJobs === 1 ? "alert.headline.one" : "alert.headline.many", {
          count: openJobs,
        });

  const detail =
    openJobs === 0
      ? emailOnNewJobs
        ? t("alert.detail.noneEmail")
        : t("alert.detail.none")
      : atCap
        ? t("alert.detail.atCapacity", {
            active: capacity.activeClaims,
            max: capacity.maxActiveClaims,
          })
        : t("alert.detail.race");

  return (
    <Card className="p-5" data-testid="editor-job-alert">
      <div className="flex flex-wrap items-center gap-4">
        <div className="rounded-xl border border-themed bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] p-2.5 text-[var(--color-primary)]">
          <Inbox className="h-5 w-5" />
        </div>

        {/* basis-64, not bare flex-1: with `min-w-0 flex-1` alone this block
            shrinks toward zero instead of wrapping, so at 390px the headline
            broke onto four lines beside a squeezed button. A basis makes the
            row run out of space and send the link to its own line, which is
            what flex-wrap is here for. Desktop is unchanged — flex-1 still
            grows past the basis whenever there is room. */}
        <div className="min-w-0 flex-1 basis-64">
          <p className="text-base font-semibold text-themed">{headline}</p>
          <p className="mt-0.5 text-xs text-themed-muted">{detail}</p>
        </div>

        {openJobs > 0 && !atCap ? (
          <Link
            href="/editor/marketplace"
            className="shrink-0 rounded-lg border border-themed px-3 py-2 text-sm font-medium text-themed transition-colors hover:bg-[var(--surface-hover)]"
          >
            {t("alert.cta")}
          </Link>
        ) : null}
      </div>

      <label className="mt-4 flex items-center justify-between gap-4 border-t border-themed pt-4">
        <span className="text-xs text-themed-muted">
          {t("alert.email.toggle")}
        </span>
        <input
          type="checkbox"
          checked={emailOnNewJobs}
          disabled={saving}
          onChange={(e) => void toggleEmail(e.target.checked)}
          aria-label={t("alert.email.toggle")}
          // `accent-[var(--link)]`, not `accent-blue-600`: the V2.1 palette guard
          // (__tests__/design/no-hardcoded-palette.test.ts) bans raw Tailwind
          // palette classes in new code, and --link is the token that already
          // carries this blue in BOTH themes.
          className="h-5 w-5 shrink-0 cursor-pointer accent-[var(--link)] disabled:opacity-50"
        />
      </label>
    </Card>
  );
}
