"use client";

/**
 * useConnectWithWarning — gates every social-account connect-initiation behind
 * the warmed-up-account warning modal.
 *
 * Usage: pass the RAW connect action (the one that opens the OAuth popup).
 * The hook returns:
 *   - `requestConnect(platform)` — call this from every "Connect" /
 *     "Reconnect" button instead of the raw action. It opens the warning
 *     modal and remembers which platform was requested.
 *   - `modalProps` — spread onto <ConnectWarmupWarningModal />. On confirm it
 *     runs the original action for the remembered platform; on cancel it
 *     closes and runs nothing.
 *
 * This keeps the gate DRY: a page wires its existing `startConnect` through
 * the hook once and EVERY call site (header buttons, per-card reconnect,
 * empty-state prompts) is gated automatically — there is no way to reach the
 * OAuth popup without passing through the warning.
 *
 * There is deliberately no "don't show again" path: the warning fires on every
 * single connect-initiation, by design.
 *
 * Note on popup blockers: the OAuth popup is opened from the modal's confirm
 * click, which is itself a trusted user gesture, so `window.open` is not
 * blocked.
 */

import { useCallback, useMemo, useState } from "react";
import type {
  ConnectWarmupWarningModalProps,
  ConnectWarningPlatformLabel,
} from "@/components/accounts/ConnectWarmupWarningModal";

/** Platforms whose connect flow is gated by the warning. */
export type GatedConnectPlatform =
  | "instagram"
  | "tiktok"
  | "youtube"
  | "facebook";

/** Map a gated platform key to the modal's display label. */
const PLATFORM_LABELS: Readonly<
  Record<GatedConnectPlatform, ConnectWarningPlatformLabel>
> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  youtube: "YouTube",
  facebook: "Facebook",
};

/** Resolve the display label, falling back to a generic one. */
export function connectWarningLabel(
  platform: GatedConnectPlatform | null,
): ConnectWarningPlatformLabel {
  return platform ? PLATFORM_LABELS[platform] : "account";
}

export interface UseConnectWithWarningResult {
  /**
   * Guarded entry point — opens the warning modal for `platform` instead of
   * starting OAuth immediately. Wire every Connect/Reconnect button to this.
   */
  readonly requestConnect: (platform: GatedConnectPlatform) => void;
  /** Props to spread onto <ConnectWarmupWarningModal />. */
  readonly modalProps: ConnectWarmupWarningModalProps;
  /** The platform currently pending confirmation, or null. */
  readonly pendingPlatform: GatedConnectPlatform | null;
}

/**
 * @param runConnect The raw connect action (opens the OAuth popup). Called
 *   only after the user confirms the warning.
 */
export function useConnectWithWarning(
  runConnect: (platform: GatedConnectPlatform) => void,
): UseConnectWithWarningResult {
  const [pendingPlatform, setPendingPlatform] =
    useState<GatedConnectPlatform | null>(null);

  const requestConnect = useCallback((platform: GatedConnectPlatform) => {
    // Open the warning for this platform. Always shows — no suppression.
    setPendingPlatform(platform);
  }, []);

  const onCancel = useCallback(() => {
    // Close and do nothing — the OAuth flow never starts.
    setPendingPlatform(null);
  }, []);

  const onConfirm = useCallback(() => {
    // Run the connect action DIRECTLY in the click handler (not inside a state
    // updater): the OAuth popup must open from the trusted user gesture or popup
    // blockers suppress it, and a state-updater can replay under strict/concurrent
    // mode (double-open). Snapshot the platform, clear the modal, then connect.
    const platform = pendingPlatform;
    setPendingPlatform(null);
    if (platform) runConnect(platform);
  }, [pendingPlatform, runConnect]);

  const modalProps = useMemo<ConnectWarmupWarningModalProps>(
    () => ({
      isOpen: pendingPlatform !== null,
      onCancel,
      onConfirm,
      platformLabel: connectWarningLabel(pendingPlatform),
    }),
    [pendingPlatform, onCancel, onConfirm],
  );

  return { requestConnect, modalProps, pendingPlatform };
}
