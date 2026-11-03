"use client";

/**
 * AccountsModal — connect / reconnect / disconnect, and the posting source.
 *
 * D5/D6: the owner deleted the `/accounts` page ("delete the whole surface,
 * that page is unnecessary") and moved its functions into a modal opened from
 * the Auto Poster. This is that modal.
 *
 * Owner, 2026-08-03 (screenshot of four coloured per-platform buttons + a
 * pinned Drive row): "instead of having each button be like a different
 * platform, have one dropdown ... connects and then have another button
 * beside that for the Google Drive. Right now the Google Drive looks out of
 * place." Current top-of-modal shape, two controls side by side, nothing
 * else:
 *
 *   1. **Connect account** — the platform picker, now a single dropdown
 *      (`components/accounts/AccountsContent`'s own header row). Selecting a
 *      platform runs that platform's unchanged connect path.
 *   2. **Google Drive** — a plain toggle button, right beside it, that reveals
 *      `DriveAutoPostSettings` below. This is the ONLY Drive entry point in
 *      the modal. It replaces #1256's `sticky bottom-0` collapsed row: that
 *      pin existed because the collapsed row was the ONLY way to reach Drive
 *      and rendered below the whole accounts list, past the `max-h-[75vh]`
 *      fold. A top-of-modal button is reachable by construction, so the pin
 *      is redundant now, not merely hidden.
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
import { HardDrive, Lock } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { AccountsContent } from "@/components/accounts/AccountsContent";
import { DriveAutoPostSettings } from "@/components/posts/DriveAutoPostSettings";
import { gateActionHref } from "@/components/discord/AutoEditGateNotice";
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import {
  navLockStep,
  type CreatorDiscordJoinGateView,
  type CreatorNavRules,
  type CreatorOnboardingStep,
} from "@/lib/creator/onboarding-roadmap-shared";
import { DISCORD_LINK_START_PATH } from "@/lib/discord/link-status";

/**
 * Where the locked-panel CTA goes. Discord is special: the step's own href is
 * `/settings` (the checklist home), but this popup's copy is "Join the Ripple
 * Discord" so the link must be the same join/connect destinations the Roadmap
 * Connect Discord button already uses: OAuth start, or the server's invite.
 */
function accountsLockCtaHref(
  lockedBy: CreatorOnboardingStep | null,
  nextHref: string | undefined,
  discordGate: CreatorDiscordJoinGateView | null | undefined,
): string {
  if (lockedBy?.id === "discord") {
    return discordGate ? gateActionHref(discordGate) : DISCORD_LINK_START_PATH;
  }
  return lockedBy?.href ?? nextHref ?? "/campaigns";
}

export interface AccountsModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  /** Roadmap steps from `useCreatorOnboardingRoadmap` (empty ⇒ fail open). */
  readonly roadmapSteps: ReadonlyArray<CreatorOnboardingStep>;
  /**
   * `roadmap.navRules` — the EFFECTIVE gating table (code rules plus the
   * admin's route configuration). Omitted ⇒ the code rules, so an older caller
   * still gets today's behaviour rather than an ungated modal.
   */
  readonly roadmapNavRules?: CreatorNavRules;
  /** Where the roadmap says to go next, for the locked state's CTA. */
  readonly nextStep?: { readonly title: string; readonly href: string } | null;
  /**
   * Live Discord join gate from the roadmap. Used only when this modal is
   * locked by the discord step, so "Join the Ripple Discord →" can follow
   * `gateActionHref` (OAuth link vs the server's invite) instead of Settings.
   */
  readonly discordGate?: CreatorDiscordJoinGateView | null;
  /** Bubbled up so the host can refresh anything account-derived. */
  readonly onAccountsChanged?: () => void;
  /**
   * Which section the modal should land on.
   *
   * `"posting-source"` opens with the Google Drive settings already expanded
   * and scrolled to — for a caller that already knows the creator is here for
   * Drive specifically. No current caller passes `"posting-source"` (the
   * Drive button now lives at the top of the modal, always visible, so there
   * is nothing left below the fold to deep-link past) — left as a real prop
   * rather than deleted: it is cheap, already tested, and the case it solves
   * (landing pre-expanded instead of requiring a click) is still legitimate
   * for a FUTURE caller, e.g. a direct "set up Drive" deep link.
   *
   * Defaults to `"accounts"` — the modal opened from "Your accounts" or from
   * the `?accounts=1` OAuth return keeps Drive collapsed (§8.2: an ops feature
   * must not greet a new creator).
   */
  readonly initialSection?: "accounts" | "posting-source";
}

export function AccountsModal({
  open,
  onClose,
  roadmapSteps,
  roadmapNavRules,
  nextStep,
  discordGate,
  onAccountsChanged,
  initialSection = "accounts",
}: AccountsModalProps) {
  const [sourceOpen, setSourceOpen] = useState(false);
  const sourceRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // The STEP that is blocking, not just a boolean. The accounts surface grew a
  // SECOND prerequisite on 2026-08-08 (the partner call, for the plans where a
  // human publishes), and the locked panel used to hardcode "set up a campaign
  // first" — copy that becomes a flat lie for anyone held by the other rule.
  // Asking `navLockStep` for the actual step means the panel can never name a
  // different prerequisite from the one enforcing the lock, whatever gets added
  // to NAV_RULES next. Still fails OPEN while the roadmap loads (null ⇒
  // unlocked), so a lock never flashes on a legitimate user.
  const lockedBy = navLockStep(ACCOUNTS_SURFACE_PATH, [...roadmapSteps], roadmapNavRules);
  const unlocked = lockedBy === null;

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
  // scrolls, and the Drive settings render below the full accounts list — the
  // toggle button lives at the top, so without this the panel opens off
  // screen and the click looks like it did nothing.
  useEffect(() => {
    if (!open || !sourceOpen) return;
    const id = requestAnimationFrame(() => {
      sourceRef.current?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(id);
  }, [open, sourceOpen]);

  return (
    <Modal isOpen={open} onClose={onClose} title="Your accounts" size="4xl">
      <div ref={scrollRef} className="max-h-[75vh] overflow-y-auto pr-1">
        {unlocked ? (
          <div className="space-y-6">
            <AccountsContent
              returnPath={ACCOUNTS_SURFACE_PATH}
              hideHeading
              headerAccessory={
                // ── Google Drive — the ONLY entry point to Drive
                // auto-posting in this modal. Sits beside the "Connect
                // account" dropdown per the owner's request; no longer needs
                // the #1256 `sticky bottom-0` pin, since a top-of-modal
                // button can't fall below the `max-h-[75vh]` fold the way
                // the old collapsed row could.
                <button
                  type="button"
                  data-testid="drive-source-button"
                  onClick={() => setSourceOpen((v) => !v)}
                  aria-expanded={sourceOpen}
                  aria-controls="drive-source-panel"
                  data-state={sourceOpen ? "open" : "closed"}
                  className="inline-flex items-center gap-2 rounded-xl border border-themed px-4 py-2 text-sm font-medium text-themed transition-colors hover:bg-[var(--surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] data-[state=open]:bg-[var(--surface-hover)]"
                >
                  <HardDrive className="h-4 w-4 shrink-0 text-themed-muted" aria-hidden />
                  Google Drive
                </button>
              }
            />

            {sourceOpen && (
              <div
                ref={sourceRef}
                id="drive-source-panel"
                data-testid="drive-source-panel"
                className="rounded-2xl border border-themed px-4 py-4"
              >
                <DriveAutoPostSettings
                  onAccountsChanged={onAccountsChanged}
                  // The accounts list is at the top of this same modal.
                  onShowAccounts={() => scrollRef.current?.scrollTo({ top: 0, behavior: "smooth" })}
                />
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-2xl surface-card p-8 text-center" data-testid="accounts-modal-locked">
            <Lock className="mx-auto mb-3 h-8 w-8 text-themed-dim" />
            {/* Both the heading and the CTA are derived from the step that is
                ACTUALLY blocking, so this panel tells the truth for every rule
                in NAV_RULES rather than only for the first one written. The
                `nextStep` prop is kept as the fallback for the (fail-open)
                case where the roadmap has no matching step. */}
            <h3 className="text-sm font-semibold text-themed" data-blocked-by={lockedBy?.id}>
              {lockedBy ? `${lockedBy.title} first` : "Finish setting up first"}
            </h3>
            <p className="mt-2 text-sm text-themed-muted">
              {lockedBy?.description ??
                "Finish the step above, then link Instagram, TikTok, or YouTube here."}
            </p>
            <Link
              href={accountsLockCtaHref(lockedBy, nextStep?.href, discordGate)}
              className="mt-4 inline-flex text-sm font-medium text-[var(--color-primary)] hover:opacity-80"
            >
              {lockedBy?.title ?? nextStep?.title ?? "Continue setup"} →
            </Link>
          </div>
        )}
      </div>
    </Modal>
  );
}
