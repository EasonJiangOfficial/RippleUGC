"use client";

/**
 * Step 5 — Connect your accounts (Instagram + TikTok).
 *
 * Reuses the EXISTING connect flow end to end: the warmed-up-account warning
 * modal, startOAuthFlow (popup on desktop / redirect on mobile) against
 * /api/oauth/{platform}?campaignId=… (Post-for-Me OAuth; the webhook binds
 * the new account to this campaign), the oauth_complete popup signals, and
 * the /api/accounts/sync-from-pfm reconciler. Fully skippable.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Share2, Instagram, CheckCircle2 } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { Spinner } from "@/components/ui/Spinner";
import { TikTokIcon } from "@/components/ui/PlatformIcon";
import { ConnectWarmupWarningModal } from "@/components/accounts/ConnectWarmupWarningModal";
import { useConnectWithWarning } from "@/lib/hooks/useConnectWithWarning";
import { startOAuthFlow, watchPopupClosed } from "@/lib/oauth-popup";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,
} from "@/components/onboarding/WizardChrome";
import type { WizardCampaign } from "@/components/onboarding/wizard-core";

type WizardPlatform = "instagram" | "tiktok";

interface ConnectedAccount {
  readonly id: string;
  readonly platform: string;
  readonly username: string;
}

const POLL_INTERVAL_MS = 3_000;
const POLL_MAX_ATTEMPTS = 10;
const SPINNER_CAP_MS = 90_000;

/** Narrow the campaign GET payload down to its connected accounts. */
function parseAccounts(raw: unknown): readonly ConnectedAccount[] {
  const list = (raw as { connectedAccounts?: unknown })?.connectedAccounts;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (a): a is ConnectedAccount =>
      typeof a === "object" &&
      a !== null &&
      typeof (a as ConnectedAccount).id === "string" &&
      typeof (a as ConnectedAccount).platform === "string" &&
      typeof (a as ConnectedAccount).username === "string",
  );
}

export interface StepAccountsProps {
  readonly campaign: WizardCampaign;
  readonly onNext: () => void;
  readonly onBack: () => void;
}

export function StepAccounts({ campaign, onNext, onBack }: StepAccountsProps) {
  const [accounts, setAccounts] = useState<readonly ConnectedAccount[]>([]);
  const [connecting, setConnecting] = useState<WizardPlatform | null>(null);
  const pendingRef = useRef(false);
  const pollingRef = useRef(false);
  const timersRef = useRef<number[]>([]);
  // Disposer for the popup-closed poller of the in-flight connect (or null).
  const closeWatchRef = useRef<(() => void) | null>(null);

  const refreshAccounts = useCallback(async (): Promise<
    readonly ConnectedAccount[]
  > => {
    try {
      const res = await fetch(`/api/campaigns/${campaign.id}`);
      if (!res.ok) return [];
      const next = parseAccounts(await res.json());
      setAccounts(next);
      return next;
    } catch {
      return [];
    }
  }, [campaign.id]);

  // Mount: reconcile PFM (covers hosted-success-page connects + mobile
  // redirects that resumed back into the wizard), then show what's bound.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await fetch("/api/accounts/sync-from-pfm", { method: "POST" }).catch(() => {});
      if (!cancelled) await refreshAccounts();
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshAccounts]);

  // Poll after a connect completes: reconcile, then wait for the account row.
  const runPolling = useCallback(async () => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    try {
      const before = new Set(accounts.map((a) => a.id));
      for (let i = 0; i < POLL_MAX_ATTEMPTS; i++) {
        await fetch("/api/accounts/sync-from-pfm", { method: "POST" }).catch(() => {});
        const next = await refreshAccounts();
        if (next.some((a) => !before.has(a.id))) break;
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      }
    } finally {
      pollingRef.current = false;
      setConnecting(null);
    }
  }, [accounts, refreshAccounts]);

  // OAuth completion signals — same trio the accounts page listens for:
  // postMessage from the popup, the localStorage fallback, and window focus.
  useEffect(() => {
    const onSignal = () => {
      if (!pendingRef.current) return;
      pendingRef.current = false;
      // A real completion signal arrived — stop watching the popup so a
      // later close can't reset a flow that already finished.
      closeWatchRef.current?.();
      closeWatchRef.current = null;
      void runPolling();
    };
    const messageHandler = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const t = (e.data as { type?: string })?.type;
      if (t === "oauth_complete" || t === "oauth-success") onSignal();
    };
    const storageHandler = (e: StorageEvent) => {
      if (e.key !== "oauth_signal" || !e.newValue) return;
      onSignal();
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

  // Clear any watchdog timers + the popup-closed poller on unmount.
  useEffect(() => {
    return () => {
      timersRef.current.forEach((t) => window.clearTimeout(t));
      closeWatchRef.current?.();
      closeWatchRef.current = null;
    };
  }, []);

  const runConnect = useCallback(
    (platform: "instagram" | "tiktok" | "youtube" | "facebook") => {
      if (platform !== "instagram" && platform !== "tiktok") return;
      // A new attempt supersedes any previous popup watcher.
      closeWatchRef.current?.();
      closeWatchRef.current = null;
      pendingRef.current = true;
      setConnecting(platform);
      const launch = startOAuthFlow(`/api/oauth/${platform}?campaignId=${campaign.id}`);
      if (launch.mode === "redirect") return; // page navigates away (mobile)

      // Primary watchdog: the user closed/cancelled the popup. A cancel emits
      // NO OAuth signal, so — unless a signal has already started the reconcile
      // poll — clear the "Connecting…" spinner the instant the popup closes,
      // rather than stranding it until the focus fallback or the 90s cap.
      // Polling `popup.closed` is the only close signal the opener reliably
      // gets (cross-origin COOP severs window.opener). A genuine success is
      // handled first by onSignal, which cancels this watcher.
      closeWatchRef.current = watchPopupClosed(launch.window, () => {
        closeWatchRef.current = null;
        if (pollingRef.current || !pendingRef.current) return;
        pendingRef.current = false;
        setConnecting(null);
      });

      // Backstop watchdog: never trap the step in a spinner if the popup is
      // never closed AND no signal ever arrives.
      const cap = window.setTimeout(() => {
        if (!pollingRef.current) {
          pendingRef.current = false;
          setConnecting(null);
          void refreshAccounts();
        }
      }, SPINNER_CAP_MS);
      timersRef.current = [...timersRef.current, cap];
    },
    [campaign.id, refreshAccounts],
  );

  const { requestConnect, modalProps } = useConnectWithWarning(runConnect);

  const byPlatform = (p: WizardPlatform) =>
    accounts.filter((a) => a.platform.toUpperCase() === p.toUpperCase());

  const hasAny = accounts.length > 0;

  const renderCard = (
    platform: WizardPlatform,
    title: string,
    icon: React.ReactNode,
    buttonClass: string,
  ) => {
    const linked = byPlatform(platform);
    const busy = connecting === platform;
    return (
      <motion.div variants={stepItemVariants}>
        <GlassCard className="p-5 h-full flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-xl surface-secondary border border-themed">{icon}</div>
              <h3 className="font-semibold text-themed">{title}</h3>
            </div>
            {linked.length > 0 && (
              <span className="flex items-center gap-1 text-xs text-emerald-500 dark:text-emerald-400 font-medium">
                <CheckCircle2 className="h-3.5 w-3.5" /> Connected
              </span>
            )}
          </div>
          <div className="flex-1 space-y-2">
            {linked.map((a) => (
              <div key={a.id} className="p-3 rounded-xl surface-secondary border border-themed flex items-center gap-2">
                <div className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                <span className="text-sm text-themed-muted">@{a.username}</span>
              </div>
            ))}
            {linked.length === 0 && !busy && (
              <p className="text-sm text-themed-dim">
                Posts in this campaign publish to the accounts you connect.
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
              {linked.length > 0 ? `Connect another ${title}` : `Connect ${title}`}
            </span>
          </button>
        </GlassCard>
      </motion.div>
    );
  };

  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={Share2}
        kicker="Step 5"
        title="Connect your accounts"
        sub="Link the Instagram and TikTok accounts this campaign posts to. Use warmed-up accounts — you can always add more later from the Accounts page."
      />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {renderCard(
          "instagram",
          "Instagram",
          <Instagram className="h-4 w-4 text-instagram" />,
          "mt-4 inline-flex items-center justify-center px-4 py-2.5 rounded-xl text-sm font-medium bg-gradient-to-tr from-purple-600 via-pink-500 to-orange-400 hover:from-purple-700 hover:via-pink-600 hover:to-orange-500 text-white shadow-md shadow-pink-500/25 transition-all duration-200 disabled:opacity-60",
        )}
        {renderCard(
          "tiktok",
          "TikTok",
          <TikTokIcon className="h-4 w-4" />,
          "mt-4 inline-flex items-center justify-center px-4 py-2.5 rounded-xl text-sm font-medium bg-tiktok text-white dark:text-black opacity-95 hover:opacity-100 shadow-md shadow-black/25 transition-all duration-200 disabled:opacity-60",
        )}
      </div>

      <StepActions
        primaryLabel={hasAny ? "Continue" : "Skip for now"}
        onPrimary={onNext}
        onBack={onBack}
      />

      <ConnectWarmupWarningModal {...modalProps} />
    </motion.div>
  );
}
