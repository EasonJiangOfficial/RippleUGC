"use client";

/**
 * RequiredPlatformsNudge — persistent creator-side nudge for a campaign's
 * brand-required platforms the creator hasn't connected yet (owner request
 * 2026-07-22). Mirrors CreatorPayoutPrompt's banner styling (amber, informal,
 * always-visible while the condition holds), but is PROPS-driven — the parent
 * campaign-detail page already loads `campaign.requiredPlatforms` +
 * `campaign.connectedAccounts`, so this needs no fetch of its own.
 *
 * VISIBILITY-ONLY: renders nothing once every required platform is connected,
 * and nothing at all when the campaign has no requirement. Never blocks
 * anything, never touches pay eligibility.
 */
import { AlertTriangle } from "lucide-react";
import {
  PLATFORM_LABELS,
  missingRequiredPlatforms,
} from "@/lib/campaign/required-platforms";

export function RequiredPlatformsNudge({
  requiredPlatforms,
  connectedPlatforms,
}: {
  readonly requiredPlatforms: readonly string[];
  readonly connectedPlatforms: readonly string[];
}) {
  const missing = missingRequiredPlatforms(requiredPlatforms, connectedPlatforms);
  if (missing.length === 0) return null;

  return (
    <div
      data-testid="required-platforms-nudge"
      className="mb-5 flex items-start gap-3 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_5%,transparent)] p-4"
    >
      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-warning)]" />
      <div>
        <p className="text-sm font-medium text-themed">
          This UGC deal requires posting to{" "}
          {missing.map((p) => PLATFORM_LABELS[p]).join(", ")}
        </p>
        <p className="mt-0.5 text-xs text-themed-muted">
          Connect the missing account(s) below to fully use this UGC deal.
        </p>
      </div>
    </div>
  );
}
