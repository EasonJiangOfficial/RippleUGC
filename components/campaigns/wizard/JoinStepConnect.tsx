"use client";

/**
 * Step 5 — Connect accounts (JOIN wizard, INLINE connect).
 *
 * The join wizard commits NOTHING until Finish (no campaign row exists during
 * the wizard), so this step connects accounts at the ACCOUNT LEVEL — the exact
 * machinery /accounts uses: `launchOAuthWithPopupFallback` against
 * /api/oauth/<platform> with NO campaignId. The just-connected account lands
 * ORPHANED; the finish-commit then attaches it to the freshly-created replica
 * (server-side, via the shared decideCampaignAttach safety line).
 *
 * MOBILE / POPUP-BLOCKED ROUND-TRIP: the OAuth flow is a same-tab redirect on
 * mobile, and a popup-blocked desktop connect ALSO falls back to same-tab
 * (#897). Both UNLOAD this page, so before launching we ask the parent to
 * persist wizard state (`onPersistBeforeRedirect`), and pass a validated
 * `returnUrl` so the callback lands the creator back on /campaigns/join?master=
 * — the parent restores step 5 + edits + connected-platform state from
 * sessionStorage.
 *
 * Connecting stays OPTIONAL: "Continue" advances with or without any account
 * (identical to the old placeholder step's behaviour). A secondary line makes
 * clear accounts can be managed later from the campaign page.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Share2, Instagram, CheckCircle2 } from "lucide-react";
import { Card } from "@/components/shadcn/card";
import { Spinner } from "@/components/ui/Spinner";
import {
  TikTokIcon,
  YouTubeIcon,
  FacebookIcon,
} from "@/components/ui/PlatformIcon";
import { ConnectWarmupWarningModal } from "@/components/accounts/ConnectWarmupWarningModal";
import {
  useConnectWithWarning,
  type GatedConnectPlatform,
} from "@/lib/hooks/useConnectWithWarning";
import { launchOAuthWithPopupFallback, watchPopupClosed } from "@/lib/oauth-popup";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,
} from "@/components/onboarding/WizardChrome";

type WizardPlatform = "instagram" | "tiktok" | "youtube" | "facebook";

interface AccountRow {
  readonly id: string;
  readonly platform: string;
  readonly username: string;
}

const POLL_INTERVAL_MS = 3_000;
const POLL_MAX_ATTEMPTS = 10;
const SPINNER_CAP_MS = 90_000;

/** The platforms this step offers — mirrors the /accounts connect set. */
const PLATFORMS: readonly WizardPlatform[] = [
  "instagram",
  "tiktok",
  "youtube",
  "facebook",
];

/** Narrow the /api/accounts payload down to the fields this step renders. */
function parseAccounts(raw: unknown): readonly AccountRow[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (a): a is AccountRow =>
      typeof a === "object" &&
      a !== null &&
      typeof (a as AccountRow).id === "string" &&
      typeof (a as AccountRow).platform === "string" &&
      typeof (a as AccountRow).username === "string",
  );
}

export interface JoinStepConnectProps {
  /** Master id — used to build the validated OAuth return destination. */
  readonly masterId: string;
  /**
   * A platform the creator just connected via a SAME-TAB round-trip
   * (/campaigns/join?...&success=<platform>), passed once on restore so this
   * step can reconcile + refresh and record it. Null in the steady state.
   */
  readonly justConnectedPlatform: WizardPlatform | null;
  /** Persist wizard state before a launch that may unload the page. */
  readonly onPersistBeforeRedirect: () => void;
  /** Report a platform the creator has connected (drives finish-time attach). */
  readonly onPlatformConnected: (platform: WizardPlatform) => void;
  readonly onNext: () => void;
  readonly onBack: () => void;
}

export function JoinStepConnect({
  masterId,
  justConnectedPlatform,
  onPersistBeforeRedirect,
  onPlatformConnected,
  onNext,
  onBack,
}: JoinStepConnectProps) {
  const [accounts, setAccounts] = useState<readonly AccountRow[]>([]);
  const [connecting, setConnecting] = useState<WizardPlatform | null>(null);
  const pendingRef = useRef(false);
  const pendingPlatformRef = useRef<WizardPlatform | null>(null);
  const pollingRef = useRef(false);
  const timersRef = useRef<number[]>([]);
  const closeWatchRef = useRef<(() => void) | null>(null);
  const isMountedRef = useRef(true);
  // Latest callback refs so the OAuth-signal effect (registered once) always
  // calls the current parent handler without re-subscribing on every render.
  const onPlatformConnectedRef = useRef(onPlatformConnected);
  onPlatformConnectedRef.current = onPlatformConnected;

  const refreshAccounts = useCallback(async (): Promise<
    readonly AccountRow[]
  > => {
    try {
      const res = await fetch("/api/accounts");
      if (!res.ok) return [];
      const next = parseAccounts(await res.json());
      if (isMountedRef.current) setAccounts(next);
      return next;
    } catch {
      return [];
    }
  }, []);

  // Poll after a connect completes (desktop popup path): reconcile PFM (covers
  // the hosted-success page + any orphaned rows), then refresh until this
  // platform gains an account this poll didn't already see.
  const runPolling = useCallback(async () => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    const platform = pendingPlatformRef.current;
    try {
      const baseline = await refreshAccounts();
      const snapshotIds = new Set(baseline.map((a) => a.id));
      for (let i = 0; i < POLL_MAX_ATTEMPTS; i++) {
        await fetch("/api/accounts/sync-from-pfm", { method: "POST" }).catch(
          () => {},
        );
        const next = await refreshAccounts();
        const done = platform
          ? next.some(
              (a) =>
                a.platform.toUpperCase() === platform.toUpperCase() &&
                !snapshotIds.has(a.id),
            )
          : next.length > snapshotIds.size;
        if (done) {
          if (platform) onPlatformConnectedRef.current(platform);
          break;
        }
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
        if (!isMountedRef.current) return;
      }
    } finally {
      pollingRef.current = false;
      if (isMountedRef.current) setConnecting(null);
    }
  }, [refreshAccounts]);

  // Mount: reconcile PFM (covers hosted-success connects + a same-tab redirect
  // that resumed back into the wizard), then show what's connected.
  useEffect(() => {
    isMountedRef.current = true;
    let cancelled = false;
    void (async () => {
      await fetch("/api/accounts/sync-from-pfm", { method: "POST" }).catch(
        () => {},
      );
      if (!cancelled) await refreshAccounts();
    })();
    return () => {
      cancelled = true;
      isMountedRef.current = false;
      timersRef.current.forEach((t) => window.clearTimeout(t));
      closeWatchRef.current?.();
      closeWatchRef.current = null;
    };
  }, [refreshAccounts]);

  // Same-tab return: the creator connected via a full-page redirect, so no
  // popup signal ever fired. Reconcile + refresh, and record the platform so
  // the finish-time attach picks it up.
  useEffect(() => {
    if (!justConnectedPlatform) return;
    onPlatformConnectedRef.current(justConnectedPlatform);
    pendingPlatformRef.current = justConnectedPlatform;
    void runPolling();
  }, [justConnectedPlatform, runPolling]);

  // OAuth completion signals (desktop popup path) — postMessage + storage +
  // focus, exactly the trio /accounts + the create wizard listen for.
  useEffect(() => {
    const onSignal = (platformFromSignal?: string | null) => {
      if (!pendingRef.current) return;
      pendingRef.current = false;
      closeWatchRef.current?.();
      closeWatchRef.current = null;
      const platform =
        (platformFromSignal?.toLowerCase() as WizardPlatform | undefined) ??
        pendingPlatformRef.current ??
        undefined;
      if (platform) pendingPlatformRef.current = platform;
      void runPolling();
    };
    const messageHandler = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const data = e.data as { type?: string; platform?: string; success?: boolean };
      if (data?.type !== "oauth_complete") return;
      if (data.success === false) {
        // Failed/cancelled connect — clear the spinner, add nothing.
        pendingRef.current = false;
        closeWatchRef.current?.();
        closeWatchRef.current = null;
        if (isMountedRef.current) setConnecting(null);
        return;
      }
      onSignal(data.platform);
    };
    const storageHandler = (e: StorageEvent) => {
      if (e.key !== "oauth_signal" || !e.newValue) return;
      try {
        const parsed = JSON.parse(e.newValue) as {
          platform?: string;
          success?: boolean;
        };
        if (parsed?.success === false) {
          pendingRef.current = false;
          closeWatchRef.current?.();
          closeWatchRef.current = null;
          if (isMountedRef.current) setConnecting(null);
          return;
        }
        onSignal(parsed?.platform);
      } catch {
        onSignal();
      }
    };
    const focusHandler = () => onSignal();
    window.addEventListener("message", messageHandler);
    window.addEventListener("storage", storageHandler);
    window.addEventListener("focus", focusHandler);
    return () => {
      window.removeEventListener("message", messageHandler);
      window.removeEventListener("storage", storageHandler);
      window.removeEventListener("focus", focusHandler);
    };
  }, [runPolling]);

  const runConnect = useCallback(
    (platform: GatedConnectPlatform) => {
      closeWatchRef.current?.();
      closeWatchRef.current = null;
      pendingRef.current = true;
      pendingPlatformRef.current = platform;
      setConnecting(platform);

      // Persist wizard state BEFORE launching — a mobile / popup-blocked
      // connect is a same-tab redirect that unloads this page.
      onPersistBeforeRedirect();

      const returnTo = `/campaigns/join?master=${encodeURIComponent(masterId)}`;
      const launch = launchOAuthWithPopupFallback(
        `/api/oauth/${platform}?returnUrl=${encodeURIComponent(returnTo)}`,
      );
      // Mobile redirect, OR a desktop popup the browser blocked (converted to
      // the same same-tab redirect) — the page is unloading; no watchdogs.
      if (launch.mode === "redirect") return;

      // Desktop popup: clear the spinner the instant the user closes/cancels
      // the popup (a cancel emits no OAuth signal).
      closeWatchRef.current = watchPopupClosed(launch.window, () => {
        closeWatchRef.current = null;
        if (pollingRef.current || !pendingRef.current) return;
        pendingRef.current = false;
        if (isMountedRef.current) setConnecting(null);
      });

      // Backstop: never trap the step in a spinner if neither a signal nor a
      // popup-close ever arrives.
      const cap = window.setTimeout(() => {
        if (!pollingRef.current) {
          pendingRef.current = false;
          if (isMountedRef.current) setConnecting(null);
          void refreshAccounts();
        }
      }, SPINNER_CAP_MS);
      timersRef.current = [...timersRef.current, cap];
    },
    [masterId, onPersistBeforeRedirect, refreshAccounts],
  );

  const { requestConnect, modalProps } = useConnectWithWarning(runConnect);

  const byPlatform = (p: WizardPlatform) =>
    accounts.filter((a) => a.platform.toUpperCase() === p.toUpperCase());

  const CARD_META: Record<
    WizardPlatform,
    { title: string; icon: React.ReactNode; buttonClass: string }
  > = {
    instagram: {
      title: "Instagram",
      icon: <Instagram className="h-4 w-4 text-instagram" />,
      buttonClass:
        "mt-4 inline-flex items-center justify-center px-4 py-2.5 rounded-xl text-sm font-medium bg-gradient-to-tr from-purple-600 via-pink-500 to-orange-400 hover:from-purple-700 hover:via-pink-600 hover:to-orange-500 text-white shadow-md shadow-pink-500/25 transition-all duration-200 disabled:opacity-60",
    },
    tiktok: {
      title: "TikTok",
      icon: <TikTokIcon className="h-4 w-4" />,
      buttonClass:
        "mt-4 inline-flex items-center justify-center px-4 py-2.5 rounded-xl text-sm font-medium bg-tiktok text-white dark:text-black opacity-95 hover:opacity-100 shadow-md shadow-black/25 transition-all duration-200 disabled:opacity-60",
    },
    youtube: {
      title: "YouTube",
      icon: <YouTubeIcon className="h-4 w-4" />,
      buttonClass:
        "mt-4 inline-flex items-center justify-center px-4 py-2.5 rounded-xl text-sm font-medium bg-[var(--chart-youtube)] text-white opacity-95 hover:opacity-100 shadow-md shadow-black/15 transition-all duration-200 disabled:opacity-60",
    },
    facebook: {
      title: "Facebook",
      icon: <FacebookIcon className="h-4 w-4" />,
      buttonClass:
        "mt-4 inline-flex items-center justify-center px-4 py-2.5 rounded-xl text-sm font-medium bg-[var(--chart-facebook)] text-white opacity-95 hover:opacity-100 shadow-md shadow-black/15 transition-all duration-200 disabled:opacity-60",
    },
  };

  const renderCard = (platform: WizardPlatform) => {
    const { title, icon, buttonClass } = CARD_META[platform];
    const linked = byPlatform(platform);
    const busy = connecting === platform;
    return (
      <motion.div key={platform} variants={stepItemVariants}>
        <Card className="p-5 h-full flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-xl surface-secondary border border-themed">
                {icon}
              </div>
              <h3 className="font-semibold text-themed">{title}</h3>
            </div>
            {linked.length > 0 && (
              <span className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                <CheckCircle2 className="h-3.5 w-3.5" /> Connected
              </span>
            )}
          </div>
          <div className="flex-1 space-y-2">
            {linked.map((a) => (
              <div
                key={a.id}
                className="p-3 rounded-xl surface-secondary border border-themed flex items-center gap-2"
              >
                <div className="w-1.5 h-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400" />
                <span className="text-sm text-themed-muted">@{a.username}</span>
              </div>
            ))}
            {linked.length === 0 && !busy && (
              <p className="text-sm text-themed-dim">
                Connect the {title} account this campaign posts from.
              </p>
            )}
            {busy && (
              <div className="flex items-center gap-2 text-sm text-themed-muted">
                <Spinner size="sm" /> Connecting… finish in the popup window.
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => requestConnect(platform)}
            disabled={busy}
            className={buttonClass}
          >
            {icon}
            <span className="ml-2">
              {linked.length > 0
                ? `Connect another ${title}`
                : `Connect ${title}`}
            </span>
          </button>
        </Card>
      </motion.div>
    );
  };

  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={Share2}
        kicker="Step 5"
        title="Connect accounts"
        sub="Link the accounts this campaign posts from. Connect now and they attach to your campaign the moment you finish — or skip and connect later."
      />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {PLATFORMS.map(renderCard)}
      </div>

      <p className="mt-4 text-xs text-themed-dim">
        Connecting is optional — you can add or remove accounts anytime later
        from the campaign page.
      </p>

      {/* Connecting stays OPTIONAL — "Continue" advances with or without any
          account, exactly as the prior informational step did. */}
      <StepActions primaryLabel="Continue" onPrimary={onNext} onBack={onBack} />

      <ConnectWarmupWarningModal {...modalProps} />
    </motion.div>
  );
}
