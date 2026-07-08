"use client";

/**
 * ConnectWarmupWarningModal — the warmed-up-account warning shown EVERY time
 * a user initiates connecting an Instagram / TikTok / YouTube creator account.
 *
 * Why: connecting a brand-new / un-warmed account to autoposting is the single
 * biggest cause of platform suspensions and shadow-bans. The platforms flag
 * fresh accounts that suddenly start posting on a schedule. We surface a hard
 * warning BEFORE the OAuth popup opens so the user can back out and pick a
 * warmed-up account instead.
 *
 * Intentionally has NO "don't show again" suppression — the product decision
 * is to show it on every connect-initiation, from every entry point.
 *
 * Reuses components/ui/Modal (glass panel, Escape-to-close, scroll-lock) and
 * the app Button. Google-Drive / other non-social connects are NOT routed
 * through this — only the three social creator platforms.
 */

import { AlertTriangle, Flame, Film, Ban } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";

/** Human-readable label for the platform being connected, for the headline. */
export type ConnectWarningPlatformLabel =
  | "Instagram"
  | "TikTok"
  | "YouTube"
  | "Facebook"
  | "account";

export interface ConnectWarmupWarningModalProps {
  /** Whether the warning is currently shown. */
  readonly isOpen: boolean;
  /** Cancel — closes the modal and does NOT start the OAuth flow. */
  readonly onCancel: () => void;
  /** Confirm — runs the original connect action (opens the OAuth popup). */
  readonly onConfirm: () => void;
  /**
   * Display label of the platform the user is connecting. Falls back to a
   * generic "account" so the copy still reads correctly for unknown values.
   */
  readonly platformLabel?: ConnectWarningPlatformLabel;
}

export function ConnectWarmupWarningModal({
  isOpen,
  onCancel,
  onConfirm,
  platformLabel = "account",
}: ConnectWarmupWarningModalProps) {
  const label = platformLabel === "account" ? "account" : `${platformLabel} account`;

  return (
    <Modal isOpen={isOpen} onClose={onCancel} title="Connect a warmed-up account">
      <div className="space-y-5">
        {/* Headline / lede */}
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
          <p className="text-sm text-themed">
            Only connect a{" "}
            <span className="font-bold text-amber-800 dark:text-amber-300">warmed-up</span>{" "}
            account. Connecting a brand-new or inactive {label} to autoposting
            risks a platform{" "}
            <span className="font-bold text-red-700 dark:text-red-300">suspension or ban</span>.
          </p>
        </div>

        {/* What "warmed up" means */}
        <ul className="space-y-3 text-sm text-themed-muted">
          <li className="flex items-start gap-3">
            <Flame className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              Already has a few{" "}
              <span className="font-medium text-themed">thousand views</span>, so
              the platform sees it as a real, active account.
            </span>
          </li>
          <li className="flex items-start gap-3">
            <Film className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>
              Already has{" "}
              <span className="font-medium text-themed">multiple videos</span>{" "}
              posted by hand, not an empty or day-old profile.
            </span>
          </li>
          <li className="flex items-start gap-3">
            <Ban className="mt-0.5 h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
            <span>
              Un-warmed accounts that suddenly start posting on a schedule are
              the #1 cause of{" "}
              <span className="font-medium text-themed">suspensions and bans</span>.
            </span>
          </li>
        </ul>

        {/* Actions */}
        <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end sm:gap-3">
          <Button variant="secondary" onClick={onCancel} className="w-full sm:w-auto">
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={onConfirm}
            className="w-full sm:w-auto"
            allowDuringImpersonation={false}
          >
            I understand, continue
          </Button>
        </div>
      </div>
    </Modal>
  );
}
