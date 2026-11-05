"use client";

/**
 * Step 6 — Tour the essentials: a 4-panel animated stepper covering the pages a
 * new creator uses every day (campaign page, Auto Poster, Google Drive,
 * finances).
 *
 * The Drive panel is live, not just informational: it opens the existing
 * /api/oauth/google-drive flow for this campaign.
 *
 * ── 2026-08-08: DRIVE IS OFFERED HERE, NEVER REQUIRED ──────────────────────
 * Owner, verbatim: "For the new onboarding flow don't require people to
 * connect their Google Drive. I'm moving away from that onto just using
 * Ripple."
 *
 * This docblock used to call these "the mandatory pages" and said the Drive
 * panel "absorbs the planner's new-user Drive gate messaging ('link your
 * Google Drive to unlock the post planner') — linking here satisfies that
 * gate". BOTH claims were stale, and the second was the more damaging: THERE
 * IS NO PLANNER DRIVE GATE ANYWHERE IN THE CODEBASE. Nothing in the planner,
 * NAV_RULES, or the onboarding roadmap has ever waited on `driveLinked`. The
 * panel's success line said "the planner is unlocked", which told a brand-new
 * creator their planner was locked when it was not — the exact nag the owner
 * asked us to stop.
 *
 * The panel is unchanged in every other respect: "Next" has always advanced
 * without connecting, so nobody was ever blocked here. Videos get in through
 * the Auto Poster's composer (panel 2) — "Choose a video file" →
 * POST /api/videos/presign — and Drive is the optional hands-free alternative.
 *
 * Ends with a "Go to your campaign" CTA.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Sparkles,
  Folders,
  CalendarDays,
  HardDrive,
  DollarSign,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  launchOAuthWithPopupFallback,
  watchPopupClosed,
} from "@/lib/oauth-popup";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
} from "@/components/onboarding/WizardChrome";
import type { WizardCampaign } from "@/components/onboarding/wizard-core";

interface TourPanel {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly body: string;
}

const PANELS: readonly TourPanel[] = [
  {
    icon: Folders,
    title: "Your UGC deal page",
    body: "Home base for this UGC deal: connected accounts, scheduled posts, views, and your pay structure all live here. Everything you just set up can be fine-tuned on this page.",
  },
  {
    icon: CalendarDays,
    title: "The Auto Poster",
    // THE WAY VIDEOS GET IN. Named explicitly (2026-08-08) now that Google
    // Drive is no longer presented as a required step: upload straight from
    // your computer is the default path, and this is the only panel that says
    // so.
    body: "Your daily posting schedule, and where you upload. Add a video straight from your computer, pick a time, and Ripple posts it to your connected accounts automatically.",
  },
  {
    icon: HardDrive,
    title: "Google Drive",
    body: "Completely optional. If you'd rather not upload one at a time, link Google Drive and drop videos into a folder. Ripple schedules and posts them for you automatically. You can skip this and link it any time later.",
  },
  {
    icon: DollarSign,
    title: "Finances",
    body: "Tracks what you've earned: base pay per posted video plus any view bonuses as your videos cross their milestones. Check in here to see your running total per UGC deal.",
  },
];

const DRIVE_PANEL_INDEX = 2;
const DRIVE_POLL_INTERVAL_MS = 2_000;
const DRIVE_POLL_MAX_ATTEMPTS = 15;

interface DriveStatus {
  readonly canConnect: boolean;
  readonly linked: boolean;
}

export interface StepTourProps {
  readonly campaign: WizardCampaign;
  readonly onFinish: () => void;
  readonly finishing: boolean;
  readonly onBack: () => void;
}

export function StepTour({ campaign, onFinish, finishing, onBack }: StepTourProps) {
  const [panel, setPanel] = useState(0);
  const [drive, setDrive] = useState<DriveStatus | null>(null);
  const [driveConnecting, setDriveConnecting] = useState(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const drivePendingRef = useRef(false);
  // Disposer for the popup-closed poller of the in-flight Drive connect.
  const driveCloseWatchRef = useRef<(() => void) | null>(null);
  // `pollDrive` below sleeps on setTimeout across up to DRIVE_POLL_MAX_ATTEMPTS
  // iterations and calls setState on each pass. Nothing about a loop like that
  // is reachable from an effect cleanup, so it needs an explicit unmounted flag
  // plus the id of the sleep currently in flight. A user who leaves onboarding
  // mid-poll would otherwise keep the loop running and writing into a gone tree.
  const driveUnmountedRef = useRef(false);
  const drivePollSleepRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchDrive = useCallback(async (): Promise<DriveStatus | null> => {
    try {
      const res = await fetch("/api/user/plan?drive=1");
      if (!res.ok) return null;
      const data = (await res.json()) as {
        softwareFeaturesAvailable?: boolean;
        driveLinked?: boolean;
      };
      // ⚠️ A SERVER-COMPUTED field, never `isPro || trial.isTrialing`. That OR
      // let a trial user click "Connect Google Drive" here only to have the
      // watch-folder route 403.
      //
      // ⚠️ 2026-08-15 — `softwareFeaturesAvailable`. Drive auto-post is now a
      // feature of every SOLD tier including LITE (the route moved to
      // `requireSoftwareFeatureUser`), and a trial-funded account is still
      // excluded — `isSoftwareFeatureEligible` keeps that half unchanged.
      const status: DriveStatus = {
        canConnect: Boolean(data.softwareFeaturesAvailable),
        linked: data.driveLinked === true,
      };
      if (driveUnmountedRef.current) return status;
      setDrive(status);
      return status;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    void fetchDrive();
  }, [fetchDrive]);

  // After the Drive OAuth popup signals completion, poll until the
  // user-level driveLinked flag flips (same signal the planner gate reads).
  const pollDrive = useCallback(async () => {
    for (let i = 0; i < DRIVE_POLL_MAX_ATTEMPTS; i++) {
      const status = await fetchDrive();
      if (driveUnmountedRef.current) return;
      if (status?.linked) break;
      await new Promise<void>((r) => {
        drivePollSleepRef.current = setTimeout(r, DRIVE_POLL_INTERVAL_MS);
      });
      drivePollSleepRef.current = null;
      if (driveUnmountedRef.current) return;
    }
    setDriveConnecting(false);
  }, [fetchDrive]);

  useEffect(() => {
    const onSignal = (errorReason?: string | null) => {
      if (!drivePendingRef.current) return;
      drivePendingRef.current = false;
      // A completion signal arrived — stop watching the popup so a later
      // close can't reset a flow that already finished.
      driveCloseWatchRef.current?.();
      driveCloseWatchRef.current = null;
      if (errorReason) {
        setDriveConnecting(false);
        setDriveError(
          "Drive didn't link. You can connect it anytime from the Auto Poster.",
        );
        return;
      }
      void pollDrive();
    };
    const messageHandler = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const d = e.data as { type?: string; platform?: string; errorReason?: string | null };
      if (d?.type === "oauth_complete" && d.platform === "google-drive") {
        onSignal(d.errorReason ?? null);
      }
    };
    // storage/oauth_signal: the cross-tab, COOP-proof channel. The Drive
    // callback writes oauth_signal to localStorage; the browser fires `storage`
    // in OTHER same-origin tabs even when window.opener is severed (COOP) or the
    // provider forced the OAuth into a NEW tab — the case message + focus both
    // miss. Mirrors the wiring on /accounts, /campaigns/[id], StepAccounts.
    const storageHandler = (e: StorageEvent) => {
      if (e.key !== "oauth_signal" || !e.newValue) return;
      try {
        const d = JSON.parse(e.newValue) as {
          type?: string;
          platform?: string;
          errorReason?: string | null;
        };
        if (d?.type === "oauth_complete" && d.platform === "google-drive") {
          onSignal(d.errorReason ?? null);
        }
      } catch {
        // Ignore malformed payloads.
      }
    };
    const focusHandler = () => onSignal(null);
    window.addEventListener("message", messageHandler);
    window.addEventListener("storage", storageHandler);
    window.addEventListener("focus", focusHandler);
    return () => {
      window.removeEventListener("message", messageHandler);
      window.removeEventListener("storage", storageHandler);
      window.removeEventListener("focus", focusHandler);
    };
  }, [pollDrive]);

  // Stop polling the popup on unmount so the interval never outlives us, and
  // stop the Drive link poller in the same place.
  useEffect(() => {
    driveUnmountedRef.current = false;
    return () => {
      driveUnmountedRef.current = true;
      driveCloseWatchRef.current?.();
      driveCloseWatchRef.current = null;
      if (drivePollSleepRef.current !== null) {
        clearTimeout(drivePollSleepRef.current);
        drivePollSleepRef.current = null;
      }
    };
  }, []);

  const handleConnectDrive = () => {
    // A new attempt supersedes any previous popup watcher.
    driveCloseWatchRef.current?.();
    driveCloseWatchRef.current = null;
    drivePendingRef.current = true;
    setDriveError(null);
    setDriveConnecting(true);
    // launchOAuthWithPopupFallback (NOT openOAuthPopup): a BLOCKED desktop popup
    // (window.open → null) now falls back to a same-tab redirect instead of
    // leaving "Waiting for Google…" up with nothing navigating. On the redirect
    // path (mobile or blocked) the page unloads — no popup to watch.
    const launch = launchOAuthWithPopupFallback(
      `/api/oauth/google-drive?campaignId=${campaign.id}`,
    );
    if (launch.mode === "redirect") return;
    const popup = launch.window;
    // Detect the user closing/cancelling the popup. The Drive connect had NO
    // spinner cap at all, so a close with no completion signal (the
    // postMessage / focus fallbacks can BOTH miss — window.opener severed by
    // COOP, or focus never returning to this tab) left "Waiting for Google…"
    // spinning forever. Polling `popup.closed` clears it. A real success is
    // handled first by the message/focus signal, which cancels this watcher.
    driveCloseWatchRef.current = watchPopupClosed(popup, () => {
      driveCloseWatchRef.current = null;
      if (!drivePendingRef.current) return;
      drivePendingRef.current = false;
      setDriveConnecting(false);
    });
  };

  const active = PANELS[panel];
  const isLast = panel === PANELS.length - 1;
  const Icon = active.icon;

  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={Sparkles}
        kicker="Step 6"
        title="Tour the essentials"
        sub="Four places you'll use every day. That's the whole tour."
      />

      {/* Panel rail */}
      <motion.div variants={stepItemVariants} className="flex items-center gap-2 mb-4">
        {PANELS.map((p, i) => (
          <button
            key={p.title}
            type="button"
            aria-label={p.title}
            onClick={() => setPanel(i)}
            className={cn(
              "h-2 transition-colors duration-state ease-state",
              i === panel
                ? "w-8 bg-[var(--color-primary)]"
                : "w-2 bg-[var(--border-strong)] hover:bg-[var(--color-primary)]",
            )}
          />
        ))}
        <span className="ml-2 nums text-[11px] font-semibold uppercase tracking-[0.14em] text-themed-muted">
          {panel + 1} of {PANELS.length}
        </span>
      </motion.div>

      <motion.div variants={stepItemVariants}>
        <div className="surface-card p-0 overflow-hidden">
          <AnimatePresence mode="wait">
            <motion.div
              key={panel}
              initial={{ opacity: 0, x: 24 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -24 }}
              transition={{ duration: 0.25, ease: "easeOut" }}
              className="p-6 sm:p-8 min-h-[16rem] flex flex-col"
            >
              <div className="flex items-center gap-3 mb-3">
                <div className="p-2.5 border border-[var(--hairline)] text-[var(--color-primary)]">
                  <Icon className="h-5 w-5" />
                </div>
                <h3 className="text-heading-3 text-themed">{active.title}</h3>
              </div>
              <p className="text-body text-themed-muted max-w-xl">{active.body}</p>

              {/* Drive panel: real connect action */}
              {panel === DRIVE_PANEL_INDEX && (
                <div className="mt-5">
                  {drive?.linked ? (
                    <span className="inline-flex items-center gap-2 text-body-sm text-[var(--color-success)]">
                      {/* Was: "Google Drive linked — the planner is unlocked."
                          The planner was never locked behind Drive (no such
                          gate exists — see the module docblock), so that line
                          invented a requirement. It now states what linking
                          actually does. */}
                      <CheckCircle2 className="h-4 w-4" /> Google Drive linked: drop videos in the folder and Ripple takes it from there.
                    </span>
                  ) : driveConnecting ? (
                    <span className="inline-flex items-center gap-2 text-body-sm text-themed-muted">
                      <RippleLoader
                        variant="inline"
                        hideLabel
                        color="current"
                        label="Waiting for Google"
                        size={14}
                      />{" "}
                      Waiting for Google… finish in the popup window.
                    </span>
                  ) : drive !== null && !drive.canConnect ? (
                    <p className="text-body-sm text-themed-muted">
                      Drive auto-post is a Pro feature. You can link it later from
                      the Auto Poster. Uploading videos yourself works on every plan.
                    </p>
                  ) : (
                    <Button type="button" variant="primary" size="sm" onClick={handleConnectDrive}>
                      <HardDrive className="h-4 w-4 mr-2" /> Connect Google Drive
                    </Button>
                  )}
                  {driveError && (
                    <p className="mt-2 text-body-sm text-[var(--color-warning)]" role="alert">
                      {driveError}
                    </p>
                  )}
                </div>
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      </motion.div>

      {/* Navigation */}
      <motion.div variants={stepItemVariants} className="mt-8 flex items-center gap-3">
        <Button
          variant="ghost"
          size="md"
          onClick={() => (panel === 0 ? onBack() : setPanel((p) => p - 1))}
          disabled={finishing}
        >
          <ChevronLeft className="mr-1 h-4 w-4" /> Back
        </Button>
        {isLast ? (
          <Button
            variant="primary"
            size="md"
            onClick={onFinish}
            isLoading={finishing}
            className="min-w-[12rem]"
          >
            Go to your UGC deal
            {!finishing && <ChevronRight className="ml-1 h-4 w-4" />}
          </Button>
        ) : (
          <Button
            variant="primary"
            size="md"
            onClick={() => setPanel((p) => p + 1)}
            className="min-w-[10rem]"
          >
            Next <ChevronRight className="ml-1 h-4 w-4" />
          </Button>
        )}
      </motion.div>
    </motion.div>
  );
}
