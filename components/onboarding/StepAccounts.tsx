"use client";

/**
 * Step 5 — Connect your accounts (Instagram, TikTok, Facebook, YouTube).
 *
 * Reuses the EXISTING connect flow end to end: the warmed-up-account warning
 * modal, startOAuthFlow (popup on desktop / redirect on mobile) against
 * /api/oauth/{platform}?campaignId=… (Post-for-Me OAuth; the webhook binds
 * the new account to this deal), the oauth_complete popup signals, and
 * the /api/accounts/sync-from-pfm reconciler. Fully skippable. Cards stay
 * visible even when a platform is env-disabled locally: same as /accounts,
 * we never omit a platform because its OAuth app is missing.
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { Share2, Instagram } from "lucide-react";
import { cn } from "@/lib/utils";
import { RippleLoader } from "@/components/shadcn/ripple-loader";
import {
  FacebookIcon,
  TikTokIcon,
  YouTubeIcon,
} from "@/components/ui/PlatformIcon";
import { ConnectWarmupWarningModal } from "@/components/accounts/ConnectWarmupWarningModal";
import { BoundElsewhereCard } from "@/components/accounts/BoundElsewhereCard";
import { useConnectWithWarning } from "@/lib/hooks/useConnectWithWarning";
import {
  launchOAuthWithPopupFallback,
  watchPopupClosed,
} from "@/lib/oauth-popup";
import { parseBoundElsewhere } from "@/lib/oauth-connect-helpers";
import {
  stepListVariants,
  stepItemVariants,
  StepHeading,
  StepActions,
} from "@/components/onboarding/WizardChrome";
import type { WizardCampaign } from "@/components/onboarding/wizard-core";
import { AlertTriangle } from "lucide-react";
import {
  PLATFORM_LABELS,
  missingRequiredPlatforms,
} from "@/lib/campaign/required-platforms";
import { formatHandle } from "@/lib/platform-display";

type WizardPlatform = "instagram" | "tiktok" | "youtube" | "facebook";

/** Same set /accounts offers. Never filter this list by env. */
const PLATFORMS: readonly {
  readonly platform: WizardPlatform;
  readonly title: string;
}[] = [
  { platform: "instagram", title: "Instagram" },
  { platform: "tiktok", title: "TikTok" },
  { platform: "facebook", title: "Facebook" },
  { platform: "youtube", title: "YouTube" },
];

interface ConnectedAccount {
  readonly id: string;
  readonly platform: string;
  readonly username: string;
}

/**
 * The one connect-button treatment. V2.1 kills the Instagram gradient and the
 * TikTok drop shadow: two equally-weighted actions can't both be the view's
 * one Klein primary, so both are the hard-edged secondary control and the
 * platform identity is carried by its icon (the `text-instagram` /
 * `text-tiktok` tokens) — colour as information, not as decoration.
 */
const CONNECT_BUTTON_CLASS =
  "mt-4 inline-flex items-center justify-center border border-[var(--border-strong)] px-4 py-2.5 text-body-sm font-medium text-themed transition-colors duration-state ease-state hover:bg-[var(--surface-hover)] active:translate-y-px disabled:opacity-60";

/** 7px square status dot — the spec's status mark. Never a filled pill. */
const STATUS_DOT_CLASS = "inline-block h-[7px] w-[7px] shrink-0";

const POLL_INTERVAL_MS = 1_500;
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
  /**
   * Override the "Step N" kicker. This leaf is shared by the onboarding
   * wizard (where it really is step 5, the default) and the create/join
   * wizards (where the fulfilment step now leads, shifting it to step 6).
   */
  readonly stepNumber?: number;
}

export function StepAccounts({
  campaign,
  onNext,
  onBack,
  stepNumber = 5,
}: StepAccountsProps) {
  const [accounts, setAccounts] = useState<readonly ConnectedAccount[]>([]);
  const [connecting, setConnecting] = useState<WizardPlatform | null>(null);
  // Platform → the outcome of the last connect attempt that couldn't attach
  // (either actively bound to ANOTHER campaign, or reactivated orphaned
  // because this campaign's slot is already occupied). Rendered as an
  // explicit card state so the user is never left staring at a silent no-op.
  const [boundElsewhere, setBoundElsewhere] = useState<
    Partial<
      Record<
        WizardPlatform,
        { readonly campaignName: string; readonly reason: "bound_elsewhere" | "slot_occupied" }
      >
    >
  >({});
  const pendingRef = useRef(false);
  // The platform of the in-flight connect, so the post-connect poll attaches
  // exactly that platform to THIS campaign and reads its bound-elsewhere state.
  const pendingPlatformRef = useRef<WizardPlatform | null>(null);
  const pollingRef = useRef(false);
  const timersRef = useRef<number[]>([]);
  // Disposer for the popup-closed poller of the in-flight connect (or null).
  const closeWatchRef = useRef<(() => void) | null>(null);
  // Set true the instant a VERIFIED (payload-bearing postMessage/storage, NOT
  // the payload-less `focus` fallback) completion signal is received for the
  // in-flight attempt — see onSignal. Lets runPolling's id-diff `done` check
  // resolve on a REUSED account id (re-authing an already-linked account)
  // once we have actual proof this attempt succeeded, instead of grinding
  // through the full poll budget while the card already reads "Connected"
  // (the contradictory stuck-spinner bug). Reset per attempt in runConnect.
  const signalConfirmedRef = useRef(false);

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

  // Poll after a connect completes: reconcile (ATTACHING the just-connected
  // platform to THIS campaign — the campaign page's explicit params, which the
  // old param-less passive call never did, so a reconnect of an existing row
  // attached to nothing and looped), then stop as soon as the campaign gains
  // that platform OR the account is reported bound to another campaign.
  const runPolling = useCallback(async () => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    const platform = pendingPlatformRef.current;
    try {
      // Snapshot the account ids already present on THIS campaign when
      // polling starts. Without this, "connect ANOTHER account of the same
      // platform" resolved the poll instantly on the OLD account — the
      // predicate below only checked "does the campaign have a same-platform
      // account", which was already true before the new connect even landed.
      // A same-platform account only counts as "done" now if it's NEW vs this
      // snapshot (brand-new row) or wasn't in it (a pre-existing row that just
      // got adopted/re-pointed onto this campaign) — both cases collapse into
      // "not in the snapshot", since `next` here is already scoped to this
      // campaign's connected accounts only (parseAccounts reads the campaign
      // GET's own connectedAccounts field).
      //
      // Re-authing/reconnecting the SAME account already on THIS campaign
      // would otherwise never resolve early (its id is already in
      // snapshotIds) — that used to be an accepted tradeoff (the spinner ran
      // the full POLL_MAX_ATTEMPTS budget while the card already read
      // "Connected", a contradictory stuck-spinner state). Fixed via
      // signalConfirmedRef below: once a VERIFIED completion signal proves
      // THIS attempt genuinely succeeded, the id-diff relaxes to accept the
      // reused id too — without reopening the R4 bug (resolving on click,
      // before any signal ever arrives), since signalConfirmedRef only ever
      // flips true in response to a real signal.
      const baseline = await refreshAccounts();
      const snapshotIds = new Set(baseline.map((a) => a.id));
      for (let i = 0; i < POLL_MAX_ATTEMPTS; i++) {
        if (platform) {
          const res = await fetch(
            `/api/accounts/sync-from-pfm?campaignId=${encodeURIComponent(
              campaign.id,
            )}&attach=true&platform=${platform}`,
            { method: "POST" },
          ).catch(() => null);
          const body =
            res && res.ok ? await res.json().catch(() => null) : null;
          // Actively bound to another campaign → surface it and stop. Never
          // move it automatically; never loop on the silent no-op. Takes
          // precedence over the done-predicate below.
          const be = parseBoundElsewhere(body).find(
            (b) => b.platform.toUpperCase() === platform.toUpperCase(),
          );
          if (be) {
            setBoundElsewhere((prev) => ({
              ...prev,
              [platform]: {
                campaignName: be.campaignName ?? "another UGC deal",
                reason: be.reason ?? "bound_elsewhere",
              },
            }));
            break;
          }
        } else {
          await fetch("/api/accounts/sync-from-pfm", { method: "POST" }).catch(
            () => {},
          );
        }
        const next = await refreshAccounts();
        // Break when THIS campaign gains a same-platform account this poll
        // did NOT already see at the start — covers both a reconnect that
        // REUSES an existing row id (adopted/re-pointed onto this campaign)
        // and a brand-new row, while never firing on an account that was
        // already sitting here before this connect attempt began.
        const done = platform
          ? next.some(
              (a) =>
                a.platform.toUpperCase() === platform.toUpperCase() &&
                (!snapshotIds.has(a.id) || signalConfirmedRef.current),
            )
          : next.length > snapshotIds.size;
        if (done) break;
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
      }
    } finally {
      pollingRef.current = false;
      setConnecting(null);
    }
  }, [campaign.id, refreshAccounts]);

  // OAuth completion signals — same trio the accounts page listens for:
  // postMessage from the popup, the localStorage fallback, and window focus.
  useEffect(() => {
    const onSignal = (
      signal?: {
        platform?: unknown;
        boundElsewhere?: unknown;
        success?: unknown;
      } | null,
    ) => {
      if (!pendingRef.current) return;
      pendingRef.current = false;
      // A real completion signal arrived — stop watching the popup so a
      // later close can't reset a flow that already finished.
      closeWatchRef.current?.();
      closeWatchRef.current = null;
      // An explicit desktop-popup FAILURE (`success:false`) is never proof of
      // a connection — clear the spinner immediately instead of running the
      // attach/id-diff poll against an account that was never created.
      if (signal && (signal as { success?: unknown }).success === false) {
        setConnecting(null);
        return;
      }
      // Seed a one-shot "couldn't attach" outcome the OAuth callback threaded
      // onto the completion signal. slot_occupied is non-idempotent (the row
      // is already orphaned server-side), so the poll below can't re-derive it
      // — seed from the signal (through the trusted normalizer, never raw) and
      // resolve the spinner without polling. The focus fallback carries no
      // payload, so it still falls through to the reconcile poll.
      const platform = pendingPlatformRef.current;
      if (signal && platform) {
        const seeded = parseBoundElsewhere(signal).find(
          (b) => b.platform.toUpperCase() === platform.toUpperCase(),
        );
        if (seeded) {
          setBoundElsewhere((prev) => ({
            ...prev,
            [platform]: {
              campaignName: seeded.campaignName ?? "another UGC deal",
              reason: seeded.reason ?? "bound_elsewhere",
            },
          }));
          setConnecting(null);
          return;
        }
        // A genuine, payload-bearing completion signal (postMessage/storage —
        // never the payload-less `focus` fallback) is itself proof THIS
        // attempt succeeded, even when the resulting row reuses an already-
        // linked account's id. See signalConfirmedRef's declaration.
        signalConfirmedRef.current = true;
      }
      void runPolling();
    };
    const messageHandler = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const t = (e.data as { type?: string })?.type;
      if (t === "oauth_complete" || t === "oauth-success") onSignal(e.data);
    };
    const storageHandler = (e: StorageEvent) => {
      if (e.key !== "oauth_signal" || !e.newValue) return;
      let parsed: { platform?: unknown; boundElsewhere?: unknown } | null = null;
      try {
        parsed = JSON.parse(e.newValue);
      } catch {
        parsed = null;
      }
      onSignal(parsed);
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
    (platform: WizardPlatform) => {
      // A new attempt supersedes any previous popup watcher.
      closeWatchRef.current?.();
      closeWatchRef.current = null;
      pendingRef.current = true;
      signalConfirmedRef.current = false;
      // Record the platform so the post-connect poll attaches exactly it, and
      // clear any prior "already connected elsewhere" state for a fresh try.
      pendingPlatformRef.current = platform;
      setBoundElsewhere((prev) => {
        if (!(platform in prev)) return prev;
        const next = { ...prev };
        delete next[platform];
        return next;
      });
      setConnecting(platform);
      // launchOAuthWithPopupFallback (NOT startOAuthFlow): a BLOCKED desktop
      // popup (window.open → null) now falls back to the same same-tab redirect
      // the mobile path uses instead of arming nothing and doing nothing. Both
      // the mobile redirect and the blocked-popup fallback return mode:redirect
      // (the page is unloading), so we return early either way.
      const launch = launchOAuthWithPopupFallback(
        `/api/oauth/${platform}?campaignId=${campaign.id}`,
      );
      if (launch.mode === "redirect") return; // page navigates away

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
        // Final catch-up refresh: a close with no prior signal usually means
        // a cancel, but covers the rare race where the signal was missed
        // (e.g. a postMessage that never arrived) and the account actually
        // did land — the list should reflect the true state either way.
        void refreshAccounts();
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

  // Required platforms (owner request 2026-07-22) — VISIBILITY ONLY.
  // Connecting stays optional; this banner never blocks Continue/Skip.
  const requiredPlatforms = campaign.requiredPlatforms ?? [];
  const missingRequired = missingRequiredPlatforms(
    requiredPlatforms,
    accounts.map((a) => a.platform),
  );

  const platformIcon = (platform: WizardPlatform): React.ReactNode => {
    switch (platform) {
      case "instagram":
        return <Instagram className="h-4 w-4 text-instagram" />;
      case "tiktok":
        return <TikTokIcon className="h-4 w-4 text-themed" />;
      case "facebook":
        return (
          <FacebookIcon className="h-4 w-4 text-[var(--chart-facebook)]" />
        );
      case "youtube":
        return <YouTubeIcon className="h-4 w-4" />;
      default: {
        const _exhaustive: never = platform;
        return _exhaustive;
      }
    }
  };

  const renderCard = (
    platform: WizardPlatform,
    title: string,
    icon: React.ReactNode,
  ) => {
    const linked = byPlatform(platform);
    const busy = connecting === platform;
    // Set when the last connect couldn't attach (bound elsewhere, or this
    // slot is occupied) — shown instead of / alongside the default prompt
    // (never auto-moved). Deliberately NOT gated on `linked.length === 0`
    // (C1 fix): "Connect another <platform>" below is a supported workflow
    // even when an account is already linked (connect several, reassign via
    // the Accounts page), so an outcome from THAT attempt must stay visible
    // regardless of how many accounts are already linked — otherwise it sets
    // state nothing ever renders, the exact silent no-op this card exists to
    // prevent.
    const boundHere = boundElsewhere[platform];
    return (
      <motion.div key={platform} variants={stepItemVariants}>
        <div className="surface-card p-5 h-full flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 surface-secondary border border-[var(--hairline)]">{icon}</div>
              <h3 className="text-heading-3 text-themed">{title}</h3>
            </div>
            {linked.length > 0 && (
              <span className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--color-success)]">
                <span
                  className={cn(STATUS_DOT_CLASS, "bg-[var(--color-success)]")}
                  aria-hidden="true"
                />
                Connected
              </span>
            )}
          </div>
          <div className="flex-1 space-y-2">
            {linked.map((a) => (
              <div key={a.id} className="p-3 rounded-xl surface-secondary border border-themed flex items-center gap-2">
                <div className="w-1.5 h-1.5 rounded-full bg-[var(--color-success)]" />
                <span className="text-sm text-themed-muted">{formatHandle(a.username)}</span>
              </div>
            ))}
            {linked.length === 0 && !busy && !boundHere && (
              <p className="text-sm text-themed-dim">
                Posts in this UGC deal publish to the accounts you connect.
              </p>
            )}
            {!busy && boundHere && (
              <BoundElsewhereCard
                platformLabel={title}
                campaignName={boundHere.campaignName}
                reason={boundHere.reason}
              />
            )}
            {busy && (
              <div className="flex items-center gap-2 text-body-sm text-themed-muted">
                <RippleLoader
                  variant="inline"
                  hideLabel
                  color="current"
                  label="Connecting"
                  size={14}
                />{" "}
                Connecting… finish in the popup window.
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => requestConnect(platform)}
            disabled={busy}
            className={CONNECT_BUTTON_CLASS}
          >
            {icon}
            <span className="ml-2">
              {linked.length > 0 ? `Connect another ${title}` : `Connect ${title}`}
            </span>
          </button>
        </div>
      </motion.div>
    );
  };

  return (
    <motion.div variants={stepListVariants} initial="hidden" animate="show">
      <StepHeading
        icon={Share2}
        kicker={`Step ${stepNumber}`}
        title="Connect your accounts"
        sub="Link the Instagram, TikTok, Facebook, and YouTube accounts this deal posts to. Use warmed-up accounts; you can always add more later from the Accounts page."
      />

      {requiredPlatforms.length > 0 && (
        <div
          data-testid="required-platforms-banner"
          className="mb-4 border border-[var(--hairline)] surface-secondary px-4 py-3 text-body-sm"
        >
          <p className="text-themed-muted">
            This UGC deal requires posting to:{" "}
            <span className="font-medium text-themed">
              {requiredPlatforms
                .map(
                  (p) =>
                    PLATFORM_LABELS[p as keyof typeof PLATFORM_LABELS] ?? p,
                )
                .join(", ")}
            </span>
            .
          </p>
          {missingRequired.length > 0 && (
            <div
              data-testid="required-platforms-missing"
              className="mt-2 flex items-start gap-2 text-[var(--color-warning)]"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>
                Not yet connected:{" "}
                {missingRequired
                  .map(
                    (p) =>
                      PLATFORM_LABELS[p as keyof typeof PLATFORM_LABELS] ?? p,
                  )
                  .join(", ")}
                . Connecting is optional here: you can also connect later
                from the Accounts page.
              </p>
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {PLATFORMS.map(({ platform, title }) =>
          renderCard(platform, title, platformIcon(platform)),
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
