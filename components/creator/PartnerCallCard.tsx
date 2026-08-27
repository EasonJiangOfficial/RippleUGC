"use client";

/**
 * components/creator/PartnerCallCard.tsx — THE FORCED PARTNER-CALL STEP'S ONLY
 * ENTRY POINT.
 *
 * ═══ WHAT THIS IS FOR ══════════════════════════════════════════════════════
 * A BOOSTED campaign's posts are published BY A HUMAN (the partner's phone
 * farm), so a Ripple partner has to get on a call with the creator and log
 * into their social accounts before it can run. This card is where that call
 * gets booked.
 *
 * ⚠️ RE-KEYED 2026-08-14: this used to fire on PLAN TIER (PRO/MAX, because
 * those plans hand off to a human — lib/plan/publish-routing.ts). It now
 * fires on whether the creator has a live BOOSTED campaign, which is a
 * per-campaign fact, not a plan fact — see lib/creator/partner-call.ts's
 * module header for the full before/after. Nothing in THIS component changed
 * to make that true: it already rendered purely from `status.required`,
 * computed server-side.
 *
 * ═══ WHY /settings, AND WHY ONE MOUNT ══════════════════════════════════════
 * Mounted exactly once, by app/settings/page.tsx, directly beside
 * DiscordConnectionCard — the other forced onboarding step from the same
 * directive. Reasons are the same ones written up in that card:
 *   1. One mount site means it can never render twice on a dual account.
 *   2. It is above the facet groups, so a creator who followed the roadmap CTA
 *      lands on it without scrolling past profile/password/appearance.
 *   3. /settings is not itself nav-locked, so the destination of a gate can
 *      never be behind that same gate.
 *
 * ═══ WHAT IT WILL NOT DO ═══════════════════════════════════════════════════
 * It does NOT mark the call booked when the creator opens the calendar. The
 * booking link is a Google appointment schedule with no webhook, so a booking
 * is unobservable; inferring one from a click would be the product lying to
 * itself. Booking and attesting are two separate, separately-labelled actions,
 * and the attested state always renders the self-attested caveat verbatim from
 * the server.
 *
 * It also renders NOTHING when the gate does not apply — a creator with no
 * BOOSTED campaign (their posts auto-publish through Post-for-Me, no partner
 * involved) or a deployment with no booking URL configured never sees it at
 * all.
 */
import { useCallback, useEffect, useState } from "react";
import { CalendarClock } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import { useToast } from "@/lib/toast-context";
import { safeJson } from "@/lib/safe-json";
import {
  PARTNER_CALL_API_PATH,
  PARTNER_CALL_STEP_TITLE,
} from "@/lib/creator/partner-call";

/** Mirrors `PartnerCallStatusPayload` from app/api/creator/partner-call/route.ts. */
export interface PartnerCallStatus {
  required: boolean;
  satisfied: boolean;
  satisfiedBy: "self-attested" | "accounts-already-attached" | null;
  bookedAt: string | null;
  bookingUrl: string | null;
  selfAttestedNote: string;
}

export interface PartnerCallCardViewProps {
  /** The status from GET, or null while unknown. */
  status: PartnerCallStatus | null;
  isLoading: boolean;
  loadFailed: boolean;
  isSaving: boolean;
  onReload: () => void;
  onAttest: () => void;
  onUndoAttest: () => void;
}

/**
 * PURE PRESENTATIONAL HALF — every state as props, no fetching. Same split as
 * DiscordConnectionCard, for the same reason: no state of this card should be
 * reachable only through a network sequence, and a screenshot pass needs to be
 * able to render all of them side by side.
 */
export function PartnerCallCardView({
  status,
  isLoading,
  loadFailed,
  isSaving,
  onReload,
  onAttest,
  onUndoAttest,
}: PartnerCallCardViewProps) {
  // Not applicable ⇒ render nothing at all. Checked BEFORE the loading state so
  // the card never flashes in for a creator it does not concern.
  if (!isLoading && !loadFailed && status?.required !== true) return null;

  return (
    <Card className="p-5" data-testid="partner-call-card">
      <div className="mb-5 flex items-center gap-3">
        <div className="rounded-xl border border-themed bg-[color-mix(in_srgb,var(--color-primary)_10%,transparent)] p-2.5 text-[var(--color-primary)]">
          <CalendarClock className="h-5 w-5" />
        </div>
        <div>
          <h2 className="text-lg font-semibold text-themed">{PARTNER_CALL_STEP_TITLE}</h2>
          <p className="text-xs text-themed-dim">
            A Ripple partner posts for your boosted UGC Deal. They need one call
            with you to attach your accounts.
          </p>
        </div>
      </div>

      <div className="space-y-4">
        {isLoading ? (
          <div className="flex items-center gap-2 text-body-sm text-themed-dim">
            <RippleLoader
              variant="inline"
              hideLabel
              color="current"
              label="Loading"
              size={16}
            />
            Checking your partner call…
          </div>
        ) : loadFailed ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-body-sm text-themed-muted">
              We couldn&apos;t check your partner call just now.
            </p>
            <button
              type="button"
              onClick={onReload}
              className="inline-flex h-8 items-center border border-[var(--border-strong)] px-2.5 text-control text-themed-muted transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] hover:text-themed"
            >
              Try again
            </button>
          </div>
        ) : status?.satisfiedBy === "accounts-already-attached" ? (
          // The escape hatch, said out loud. A creator who already has accounts
          // connected is NOT asked to book, and is told why rather than being
          // left to wonder where the step went.
          <div
            data-testid="partner-call-accounts-already"
            className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3.5 shadow-[inset_2px_0_0_var(--color-success)]"
          >
            <p className="text-body-sm font-medium text-themed">
              Your accounts are already attached
            </p>
            <p className="mt-1 text-body-sm text-themed-muted">
              Nothing to book. If you add a new account and need a partner on it,
              use the booking link below.
            </p>
            {status.bookingUrl && (
              <a
                href={status.bookingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2.5 inline-flex h-8 items-center gap-1.5 border border-[var(--border-strong)] px-2.5 text-control text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
              >
                Open the booking calendar
              </a>
            )}
          </div>
        ) : status?.satisfiedBy === "self-attested" ? (
          <div
            data-testid="partner-call-attested"
            className="border border-[var(--hairline)] bg-[var(--surface-secondary)] p-3.5 shadow-[inset_2px_0_0_var(--color-success)]"
          >
            <p className="text-body-sm font-medium text-themed">
              You said you&apos;ve booked your call
            </p>
            {/* Verbatim from the server so the caveat can never be dropped or
                softened in the UI. This is the whole honesty contract of the
                self-attested marker. */}
            <p className="mt-1 text-body-sm text-themed-muted">
              {status.selfAttestedNote}
            </p>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              {status.bookingUrl && (
                <a
                  href={status.bookingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-8 items-center gap-1.5 border border-[var(--border-strong)] px-2.5 text-control text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
                >
                  Open the booking calendar
                </a>
              )}
              <button
                type="button"
                data-testid="partner-call-undo"
                onClick={onUndoAttest}
                disabled={isSaving}
                className="inline-flex h-8 items-center px-2.5 text-control text-themed-muted transition-colors duration-state ease-state hover:text-themed disabled:opacity-50"
              >
                I haven&apos;t booked yet
              </button>
            </div>
          </div>
        ) : (
          <>
            <p className="text-body-sm text-themed-muted">
              Pick a time that suits you. On the call a partner logs into your
              Instagram or TikTok with you and attaches them, so your scheduled
              posts can actually go out.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {status?.bookingUrl && (
                <a
                  href={status.bookingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  data-testid="partner-call-book-link"
                  className="inline-flex h-9 items-center gap-1.5 border border-[var(--border-strong)] px-3.5 text-control font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)]"
                >
                  <CalendarClock className="h-4 w-4" />
                  Open the booking calendar
                </a>
              )}
              <button
                type="button"
                data-testid="partner-call-attest"
                onClick={onAttest}
                disabled={isSaving}
                className="inline-flex h-9 items-center px-3.5 text-control font-medium text-[var(--color-primary)] transition-colors duration-state ease-state hover:opacity-80 disabled:opacity-50"
              >
                {isSaving ? "Saving…" : "I've booked my call"}
              </button>
            </div>
            {/* Says plainly that the button is a claim, not a check. Opening
                the calendar deliberately does NOT tick this off. */}
            <p className="text-control text-themed-dim">
              Opening the calendar doesn&apos;t tick this off. Tell us once
              you&apos;ve actually got a slot, and we&apos;ll see you there.
            </p>
          </>
        )}
      </div>
    </Card>
  );
}

/**
 * Container. Fetches, and owns the two mutations.
 */
export function PartnerCallCard() {
  const toast = useToast();
  const [status, setStatus] = useState<PartnerCallStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const load = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch(PARTNER_CALL_API_PATH, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        setLoadFailed(true);
        return;
      }
      const data = await safeJson<PartnerCallStatus>(res);
      if (data === null) {
        setLoadFailed(true);
        return;
      }
      setLoadFailed(false);
      setStatus(data);
    } catch {
      setLoadFailed(true);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const attest = async () => {
    setIsSaving(true);
    try {
      const res = await fetch(PARTNER_CALL_API_PATH, { method: "POST" });
      if (!res.ok) {
        toast.error("Couldn't save that. Please try again.");
        return;
      }
      const data = await safeJson<PartnerCallStatus>(res);
      if (data !== null) setStatus(data);
      toast.success("Thanks, see you on the call");
    } catch {
      toast.error("Couldn't save that. Please try again.");
    } finally {
      setIsSaving(false);
    }
  };

  const undoAttest = async () => {
    setIsSaving(true);
    try {
      const res = await fetch(PARTNER_CALL_API_PATH, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: "NOT_BOOKED" }),
      });
      if (!res.ok) {
        toast.error("Couldn't update that. Please try again.");
        return;
      }
      const data = await safeJson<PartnerCallStatus>(res);
      if (data !== null) setStatus(data);
    } catch {
      toast.error("Couldn't update that. Please try again.");
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <PartnerCallCardView
      status={status}
      isLoading={isLoading}
      loadFailed={loadFailed}
      isSaving={isSaving}
      onReload={() => void load()}
      onAttest={() => void attest()}
      onUndoAttest={() => void undoAttest()}
    />
  );
}
