"use client";

/**
 * MessagingSettingsCard — the Messaging Integrations section, hosting the
 * Discord + Slack integration cards (connect state + per-creator channel
 * mapping).
 *
 * SHARED BY BOTH ORG LENSES (parity, 2026-08). It ships the brand AND the
 * community Alerts page (components/alerts/AlertsDiscordCard) — the community
 * side used to hand-roll its own GlassCard with a MessageSquare glyph, a
 * "Discord" heading, and only the Discord integration, so the two lenses had
 * different chrome and community leaders had no way to reach Slack at all.
 * Both endpoints behind these cards (/api/brand/messaging/[platform]/* and
 * /api/oauth/{discord,slack}) are guarded by the SAME `requireBrandSession`
 * for both platforms and carry NO `blockIfCommunityOrg` gate, so nothing about
 * Slack 403s a community leader that would not equally 403 the Discord card
 * the community lens already rendered.
 *
 * `description` is the ONLY per-lens seam: the default copy is brand-specific
 * ("review held posts"), which is meaningless on a metrics-only COMMUNITY org
 * (see components/settings/CommunitySettingsSections — no Post Approval card),
 * so the community caller passes its own sentence. Chrome and the integration
 * list are deliberately NOT parameterised.
 */

import type { ReactNode } from "react";
import { Plug } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { MessagingIntegrationCard } from "@/components/brand/messaging/MessagingIntegrationCard";

interface MessagingSettingsCardProps {
  /** Lens-specific intro copy. Omitted → the brand (Post Approval) wording. */
  readonly description?: ReactNode;
}

export function MessagingSettingsCard({
  description,
}: MessagingSettingsCardProps = {}) {
  return (
    <GlassCard>
      <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
        <Plug className="h-5 w-5 text-indigo-500 dark:text-indigo-400" />
        <h2 className="text-base font-semibold text-themed">
          Messaging Integrations
        </h2>
      </div>

      <p className="text-sm text-themed-muted mb-4">
        {description ?? (
          <>
            Connect Discord or Slack to review held posts where your team
            already works. Map each creator to the channel their posts should be
            sent to. Every creator&apos;s posts stay in their own channel.
          </>
        )}
      </p>

      <div className="space-y-4">
        <MessagingIntegrationCard platform="DISCORD" />
        <MessagingIntegrationCard platform="SLACK" />
      </div>
    </GlassCard>
  );
}
