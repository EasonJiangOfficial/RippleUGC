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
 * Instagram-only add-on: Meta/Post for Me reject Personal accounts, and the
 * OAuth UI tells users to "switch" even when the Personal login is the UGC
 * account they want. We cannot fix Meta's requirement, and we have no way to
 * DETECT Personal vs. Business from here, so the workaround is a collapsed
 * "What if it's a Personal account?" disclosure — irrelevant to most users
 * (whose account is already Business), so it stays out of the way unless
 * opened.
 *
 * Intentionally has NO "don't show again" suppression — the product decision
 * is to show it on every connect-initiation, from every entry point.
 *
 * Reuses components/ui/Modal (glass panel, Escape-to-close, scroll-lock) and
 * the app Button. Google-Drive / other non-social connects are NOT routed
 * through this — only the three social creator platforms.
 */

import { useState } from "react";
import { AlertTriangle, Flame, Film, Ban, Instagram, ChevronDown } from "lucide-react";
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
  // Meta Graph / Post for Me only accept Instagram Business or Creator
  // accounts. Personal accounts hit a "switch account" dead-end even when
  // that personal login IS the UGC account the user wants. We cannot bypass
  // Meta's requirement; surface the workaround before leaving Ripple — but
  // collapsed by default (see the disclosure below), since we have no way to
  // detect Personal vs. Business here and this is irrelevant to most users.
  const showInstagramPersonalAccountWarning = platformLabel === "Instagram";
  const [personalAccountInfoExpanded, setPersonalAccountInfoExpanded] =
    useState(false);

  return (
    <Modal isOpen={isOpen} onClose={onCancel} title="Connect a warmed-up account">
      <div className="space-y-5">
        {/* Headline / lede.
            RIPPLE x LINEAR redesign: this modal ran on eleven raw Tailwind
            utilities across three hues (amber, red, sky), none of them tokens,
            so none of it flipped with the theme. It is the semantic trio now
            (spec §2) plus the accent for the neutral disclosure — the same
            12%-plate / 30%-hairline / full-strength-ink pairing the palette
            guard holds to AA. Emphasis inside the sentence drops from
            `font-bold` in a second colour to weight alone: two coloured words
            inside one warning sentence was three attention signals fighting.
            Copy is untouched. */}
        <div className="flex items-start gap-3 rounded-md border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_12%,var(--surface))] px-3 py-2.5">
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0"
            style={{ color: "var(--color-warning)" }}
            aria-hidden="true"
          />
          <p className="text-caption leading-relaxed text-themed-body">
            Only connect a <span className="font-medium text-themed">warmed-up</span>{" "}
            account. Connecting a brand-new or inactive {label} to autoposting
            risks a platform{" "}
            <span className="font-medium text-[var(--color-danger)]">
              suspension or ban
            </span>
            .
          </p>
        </div>

        {/* What "warmed up" means */}
        <ul className="space-y-2.5 text-caption leading-relaxed text-themed-muted">
          <li className="flex items-start gap-2.5">
            <Flame
              className="mt-0.5 h-3.5 w-3.5 shrink-0"
              style={{ color: "var(--color-warning)" }}
              aria-hidden="true"
            />
            <span>
              Already has a few{" "}
              <span className="font-medium text-themed">thousand views</span>, so
              the platform sees it as a real, active account.
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <Film
              className="mt-0.5 h-3.5 w-3.5 shrink-0"
              style={{ color: "var(--color-warning)" }}
              aria-hidden="true"
            />
            <span>
              Already has{" "}
              <span className="font-medium text-themed">multiple videos</span>{" "}
              posted by hand, not an empty or day-old profile.
            </span>
          </li>
          <li className="flex items-start gap-2.5">
            <Ban
              className="mt-0.5 h-3.5 w-3.5 shrink-0"
              style={{ color: "var(--color-danger)" }}
              aria-hidden="true"
            />
            <span>
              Un-warmed accounts that suddenly start posting on a schedule are
              the #1 cause of{" "}
              <span className="font-medium text-themed">suspensions and bans</span>.
            </span>
          </li>
        </ul>

        {showInstagramPersonalAccountWarning ? (
          /* Not a warning: a neutral aside on the card surface, so it cannot
             out-shout the amber lede above it. */
          <div className="rounded-md border border-themed bg-[var(--surface-secondary)] px-3 py-2.5">
            <button
              type="button"
              onClick={() => setPersonalAccountInfoExpanded((v) => !v)}
              className="flex min-h-11 w-full items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--background)] sm:min-h-0"
              aria-expanded={personalAccountInfoExpanded}
            >
              <Instagram
                className="h-4 w-4 shrink-0 text-themed-dim"
                aria-hidden="true"
              />
              <span className="flex-1 text-caption font-medium text-themed">
                What if it&apos;s a Personal account?
              </span>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-themed-dim transition-transform duration-state ease-state ${
                  personalAccountInfoExpanded ? "rotate-180" : ""
                }`}
                aria-hidden="true"
              />
            </button>
            {personalAccountInfoExpanded && (
              <div className="mt-2 space-y-2 pl-6 text-caption leading-relaxed text-themed">
                <p className="text-themed-muted">
                  Instagram only connects{" "}
                  <span className="font-medium text-themed">
                    Creator or Business
                  </span>{" "}
                  accounts, and will tell you to{" "}
                  <span className="font-medium">switch</span> even if your
                  Personal login is the UGC account you want.
                </p>
                <ol className="list-decimal space-y-1.5 pl-4 text-themed-muted">
                  <li>
                    In Instagram, make sure you&apos;re logged into your{" "}
                    <span className="font-medium text-themed">
                      UGC Instagram account
                    </span>{" "}
                    (use the{" "}
                    <span className="font-medium text-themed">3 dots</span>{" "}
                    menu to switch if you&apos;re not).
                  </li>
                  <li>
                    If it&apos;s still Personal, convert{" "}
                    <span className="font-medium text-themed">that</span>{" "}
                    account to Creator or Business when Instagram prompts you,
                    then continue.
                  </li>
                </ol>
              </div>
            )}
          </div>
        ) : null}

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
