/**
 * Instagram per-post settings section for the post planner.
 *
 * Currently holds one setting: the IG Trial Reel toggle. A Trial Reel is an
 * Instagram-native feature — the reel is shown ONLY to people who do NOT
 * follow the account; if it performs well it "graduates" and reaches the
 * existing followers too (either manually in the IG app, or automatically
 * when Instagram judges it a strong performer).
 *
 * One instance per selected Instagram account, mirroring TikTokPostSettings /
 * YouTubePostSettings. Unlike those, Instagram settings are ALWAYS valid —
 * there are no required fields and the off-state ({ trialReel: false }) is
 * exactly today's behavior (a normal reel) — so this section never blocks the
 * planner's submit button.
 *
 * The flag threads through to Post for Me's
 * `platform_configurations.instagram.trial_reel_type` ("manual" |
 * "performance" — see lib/providers/post-for-me.ts; field verified against
 * the PFM OpenAPI spec at https://api.postforme.dev/docs/json, 2026-06-09).
 */
"use client";

import { Instagram } from "lucide-react";
import { Toggle } from "@/components/ui/Toggle";
import { formatHandle } from "@/lib/platform-display";

/**
 * Graduation strategy for a Trial Reel. Matches PFM's `trial_reel_type` enum
 * exactly (lowercase). Kept local so this client component stays free of
 * provider-module imports (the provider layer re-declares the same literal
 * union in lib/providers/types.ts).
 *   - "manual":      the creator graduates the trial reel in the IG app.
 *   - "performance": Instagram auto-graduates it if it performs well.
 */
export type IgTrialReelType = "manual" | "performance";

export interface InstagramSettings {
  /** UI toggle — publish this reel as an IG Trial Reel. */
  trialReel: boolean;
  /** Graduation strategy. Only sent/persisted when `trialReel` is true. */
  trialReelType: IgTrialReelType;
}

/**
 * Off by default — a normal reel, byte-identical to pre-feature behavior.
 * "manual" is the safe default strategy when the toggle flips on: the
 * creator stays in control of when (and whether) the reel reaches their
 * followers, rather than IG auto-promoting it.
 */
export const DEFAULT_INSTAGRAM_SETTINGS: InstagramSettings = {
  trialReel: false,
  trialReelType: "manual",
};

/**
 * Whether the Instagram settings card should render for an account of the
 * given platform. Trial Reels are an Instagram-only feature (and every IG
 * post in this app publishes as a Reel), so the card is INSTAGRAM-exclusive.
 * Used by the planner's per-platform section filter — exported so the
 * "only renders for IG" rule is directly unit-testable.
 */
export function shouldShowInstagramSettings(
  platform: string,
  opts?: { boosted?: boolean },
): boolean {
  if (opts?.boosted) return false;
  return platform === "INSTAGRAM";
}

const TRIAL_TYPE_OPTIONS: Array<{
  value: IgTrialReelType;
  label: string;
  description: string;
}> = [
  {
    value: "manual",
    label: "Let me decide later",
    description: "You graduate the trial yourself in the Instagram app.",
  },
  {
    value: "performance",
    label: "Auto-share if it performs well",
    description:
      "Instagram publishes the trial to everyone after ~24 hours if its performance is good.",
  },
];

interface Props {
  accountId: string;
  username: string;
  settings: InstagramSettings;
  onChange: (next: InstagramSettings) => void;
}

export function InstagramPostSettings({
  accountId,
  username,
  settings,
  onChange,
}: Props) {
  const update = (patch: Partial<InstagramSettings>): void =>
    onChange({ ...settings, ...patch });

  return (
    <div
      className="border border-themed rounded-xl p-4 space-y-4"
      data-testid={`instagram-settings-${accountId}`}
    >
      {/* Account identification — mirrors the TikTok/YouTube cards */}
      <div className="flex items-center gap-3 pb-2 border-b border-themed">
        <div className="w-9 h-9 rounded-full bg-[color-mix(in_srgb,var(--color-instagram)_15%,transparent)] flex items-center justify-center">
          <Instagram className="w-5 h-5 text-[var(--color-instagram)]" aria-hidden="true" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium text-themed truncate">
            Posting to <span className="font-semibold">{formatHandle(username)}</span>
          </div>
          <div className="text-xs text-themed-dim">Instagram Reel</div>
        </div>
      </div>

      {/* Trial Reel toggle */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-themed">Trial reel</p>
          <p className="text-xs text-themed-dim mt-0.5">
            Shown to non-followers first. Instagram decides promotion based
            on performance.
          </p>
        </div>
        <Toggle
          checked={settings.trialReel}
          onChange={(next) => update({ trialReel: next })}
          ariaLabel="Post as a Trial Reel"
          testId={`instagram-trial-reel-${accountId}`}
        />
      </div>

      {/* Graduation strategy — only meaningful while the trial toggle is on */}
      {settings.trialReel && (
        <div>
          <div className="text-sm font-medium text-themed mb-1">
            When should it reach your followers?
          </div>
          <div className="space-y-2">
            {TRIAL_TYPE_OPTIONS.map((opt) => (
              <label
                key={opt.value}
                className="flex items-start gap-2 cursor-pointer"
              >
                <input
                  type="radio"
                  name={`instagram-trial-type-${accountId}`}
                  checked={settings.trialReelType === opt.value}
                  onChange={() => update({ trialReelType: opt.value })}
                  data-testid={`instagram-trial-${opt.value}-${accountId}`}
                  className="mt-0.5"
                />
                <span className="min-w-0">
                  <span className="block text-sm text-themed">{opt.label}</span>
                  <span className="block text-xs text-themed-dim">
                    {opt.description}
                  </span>
                </span>
              </label>
            ))}
          </div>
          {/* Eligibility is IG-side and not reliably pre-checkable here, so
              it's advisory only — an ineligible account surfaces a publish-
              time error on the target instead of being silently downgraded. */}
          <p className="text-xs text-themed-dim bg-[var(--surface-secondary)] border border-themed rounded-lg p-2 mt-2">
            Requires a public professional account with 1,000+ followers.
            Instagram decides eligibility at publish time.
          </p>
        </div>
      )}
    </div>
  );
}
