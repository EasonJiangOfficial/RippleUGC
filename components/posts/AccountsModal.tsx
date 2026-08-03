"use client";

/**
 * AccountsModal — connect / reconnect / disconnect, and the posting source.
 *
 * D5/D6: the owner deleted the `/accounts` page ("delete the whole surface,
 * that page is unnecessary") and moved its functions into a modal opened from
 * the Auto Poster. This is that modal. Two sections, in the order a creator
 * needs them:
 *
 *   1. **Social accounts** — `components/accounts/AccountsContent`, moved
 *      verbatim. It already renders reconnect state for expired tokens (the
 *      same `reconnectBadgeLabel` helper `AccountStatusIndicator` uses), so
 *      "expired tokens stay visible without new machinery" holds.
 *   2. **Posting source** — the Google Drive watcher, collapsed. §8.4 and §9
 *      are explicit that "Connect posting source" must stop being a permanent
 *      header button: it is step ① of the first-run checklist, "and thereafter
 *      it lives in Accounts". This is that "thereafter".
 *
 * ── The gate ────────────────────────────────────────────────────────────────
 * The deleted `app/accounts/layout.tsx` ran
 * `redirectIfCreatorNavLocked("/accounts")`. That gate is ONBOARDING
 * SEQUENCING, not authorization — `app/api/accounts/route.ts` calls
 * `requireSession()`, and that is the real boundary; no data becomes reachable
 * by losing the layout. So the rule transfers here, client-side, keyed on the
 * exact same NAV_RULES entry (now `ACCOUNTS_SURFACE_PATH` → "campaign"). A
 * creator who has not set up a campaign sees the same locked card and the same
 * next-step link they saw before, and `isNavUnlocked` still fails OPEN while
 * the roadmap loads so a lock never flashes on a legitimate user.
 */

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, HardDrive, Lock } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { AccountsContent } from "@/components/accounts/AccountsContent";
import { DriveAutoPostSettings } from "@/components/posts/DriveAutoPostSettings";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import {
  isNavUnlocked,
  type CreatorOnboardingStep,
} from "@/lib/creator/onboarding-roadmap-shared";

export interface AccountsModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Roadmap steps from `useCreatorOnboardingRoadmap` (empty ⇒ fail open). */
  readonly roadmapSteps: ReadonlyArray<CreatorOnboardingStep>;
  /** Where the roadmap says to go next, for the locked state's CTA. */
  readonly nextStep?: { readonly title: string; readonly href: string } | null;
  /** Bubbled up so the host can refresh anything account-derived. */
  readonly onAccountsChanged?: () => void;
  /**
   * Which section the modal should land on.
   *
   * `"posting-source"` opens with the Google Drive watcher already expanded
   * and scrolled to — for a caller that already knows the creator is here for
   * Drive specifically. D13 (2026-08-03) removed the header's own "Set up /
   * Edit Drive" button that used to request this section, folding Drive setup
   * into the single "Your accounts" button instead — so no current caller
   * passes `"posting-source"`, and every path opens on the default below.
   * Left as a real prop rather than deleted: it is cheap, already tested, and
   * the discoverability problem it solves (landing pre-expanded instead of
   * making a creator hunt for a collapsed row) is still a legitimate thing for
   * a FUTURE caller to ask for — e.g. a direct "set up Drive" deep link.
   *
   * Defaults to `"accounts"` — the modal opened from "Your accounts" or from
   * the `?accounts=1` OAuth return keeps the collapsed posting source (§8.2:
   * an ops feature must not greet a new creator).
   */
  readonly initialSection?: "accounts" | "posting-source";
}

export function AccountsModal({
  open,
  onClose,
  roadmapSteps,
  nextStep,
  onAccountsChanged,
  initialSection = "accounts",
}: AccountsModalProps) {
  const [sourceOpen, setSourceOpen] = useState(false);
  const sourceRef = useRef<HTMLDivElement | null>(null);
  const unlocked = isNavUnlocked(ACCOUNTS_SURFACE_PATH, [...roadmapSteps]);

  // Re-apply on every OPEN, not just on mount: this modal stays mounted with
  // `open={false}`, so `useState`'s initial value would only ever be honoured
  // once and the second visit would inherit whatever the first left behind.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open && !wasOpen.current) {
      setSourceOpen(initialSection === "posting-source");
    }
    wasOpen.current = open;
  }, [open, initialSection]);

  // Bring the section into view once it is actually in the DOM. The modal body
  // scrolls, and the posting source sits below the full accounts list.
  useEffect(() => {
    if (!open || !sourceOpen || initialSection !== "posting-source") return;
    const id = requestAnimationFrame(() => {
      sourceRef.current?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(id);
  }, [open, sourceOpen, initialSection]);

  return (
    <Modal isOpen={open} onClose={onClose} title="Your accounts" size="4xl">
      <div className="max-h-[75vh] overflow-y-auto pr-1">
        {unlocked ? (
          <div className="space-y-6">
            <AccountsContent returnPath={ACCOUNTS_SURFACE_PATH} hideHeading />

            {/* ── Posting source ─────────────────────────────────────────
                Collapsed by default. It is an ops feature, and the point of
                the redesign is that ops features stop sharing the first
                screen a brand-new creator ever sees (§8.2). */}
            <div
              ref={sourceRef}
              data-testid="posting-source-section"
              className="rounded-2xl border border-themed"
            >
              <button
                type="button"
                onClick={() => setSourceOpen((v) => !v)}
                aria-expanded={sourceOpen}
                className="flex w-full items-center gap-3 rounded-2xl px-4 py-3.5 text-left transition-colors hover:bg-black/[0.03] dark:hover:bg-white/[0.04]"
              >
                <HardDrive className="h-4 w-4 shrink-0 text-themed-muted" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-themed">
                    Posting source
                  </span>
                  <span className="block text-xs text-themed-muted">
                    Drop videos in a Google Drive folder and Ripple schedules
                    them for you.
                  </span>
                </span>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-themed-dim transition-transform ${
                    sourceOpen ? "rotate-180" : ""
                  }`}
                  aria-hidden
                />
              </button>
              {sourceOpen && (
                <div className="border-t border-themed px-4 py-4">
                  <DriveAutoPostSettings onAccountsChanged={onAccountsChanged} />
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="rounded-2xl surface-card p-8 text-center">
            <Lock className="mx-auto mb-3 h-8 w-8 text-themed-dim" />
            <h3 className="text-sm font-semibold text-themed">
              Connect accounts after your campaign
            </h3>
            <p className="mt-2 text-sm text-themed-muted">
              Set up a campaign first, then link Instagram, TikTok, or YouTube
              here.
            </p>
            <Link
              href={nextStep?.href ?? "/campaigns"}
              className="mt-4 inline-flex text-sm font-medium text-[var(--color-primary)] hover:opacity-80"
            >
              {nextStep?.title ?? "Continue setup"} →
            </Link>
          </div>
        )}
      </div>
    </Modal>
  );
}
