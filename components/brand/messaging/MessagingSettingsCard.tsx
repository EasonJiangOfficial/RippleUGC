"use client";

/**
 * MessagingSettingsCard — the Messaging Integrations section: the shared
 * shell (GlassCard, Plug glyph, "Messaging Integrations" heading, intro line)
 * plus one MessagingIntegrationCard per platform this lens may use.
 *
 * SHARED BY BOTH ORG LENSES (parity, 2026-08). It ships the brand AND the
 * community Alerts page (components/alerts/AlertsDiscordCard). The community
 * side used to hand-roll its own GlassCard with a MessageSquare glyph and a
 * "Discord" heading, so the two surfaces looked like different products; that
 * fork is gone and the CHROME here is NOT parameterised.
 *
 * `lens` is the ONLY seam, and it moves exactly two things:
 *   1. the PLATFORM ALLOWLIST — MESSAGING_PLATFORMS_BY_LENS. Community is
 *      DISCORD-ONLY: the endpoints behind these cards resolve the caller with
 *      `requireBrandSession()`, which PREFERS a BRAND membership, so a dual
 *      brand+community leader operating Slack from a community surface would
 *      be editing their BRAND org's connection (and the Slack OAuth callback
 *      returns them to /brand/settings). Community also consumes no Slack
 *      anywhere, so the connection would route nothing. See the long note on
 *      MESSAGING_PLATFORMS_BY_LENS, including what it does NOT fix.
 *   2. the COPY — a COMMUNITY org is metrics-only and has no Post Approval
 *      card (components/settings/CommunitySettingsSections), so brand wording
 *      about "held posts" would name a feature that does not exist there.
 *
 * Omit `lens` (or pass "brand") and the brand rendering is byte-identical to
 * what it has always been.
 */

import type { ReactNode } from "react";
import { GlassCard } from "@/components/ui/GlassCard";
import { MessagingIntegrationCard } from "@/components/brand/messaging/MessagingIntegrationCard";
import { Plug } from "lucide-react";
import {
  MESSAGING_PLATFORMS_BY_LENS,
  type MessagingLens,
} from "@/lib/approval/messaging-types";

interface MessagingSettingsCardProps {
  /** Which org lens is rendering. Omitted → brand. */
  readonly lens?: MessagingLens;
}

/**
 * Intro copy per lens. Each sentence may only name integrations that lens is
 * actually allowed (MESSAGING_PLATFORMS_BY_LENS) and features that lens
 * actually has — pinned by MessagingSettingsCard.lens.test.tsx.
 */
const INTRO_BY_LENS: Record<MessagingLens, ReactNode> = {
  brand: (
    <>
      Connect Discord or Slack to review held posts where your team already
      works. Map each creator to the channel their posts should be sent to.
      Every creator&apos;s posts stay in their own channel.
    </>
  ),
  community: (
    <>
      Connect your community&apos;s Discord to send members their{" "}
      <span className="font-medium text-themed">daily digest</span> and to route
      alerts. Map each member to the channel their updates should be sent to.
    </>
  ),
};

export function MessagingSettingsCard({
  lens = "brand",
}: MessagingSettingsCardProps = {}) {
  return (
    <GlassCard>
      <div className="flex items-start gap-2.5 mb-6 pb-4 border-b border-themed">
        <Plug className="h-5 w-5 text-indigo-500 dark:text-indigo-400" />
        <h2 className="text-base font-semibold text-themed">
          Messaging Integrations
        </h2>
      </div>

      <p className="text-sm text-themed-muted mb-4">{INTRO_BY_LENS[lens]}</p>

      <div className="space-y-4">
        {MESSAGING_PLATFORMS_BY_LENS[lens].map((platform) => (
          <MessagingIntegrationCard
            key={platform}
            platform={platform}
            lens={lens}
          />
        ))}
      </div>
    </GlassCard>
  );
}
