"use client";

/**
 * AlertsDiscordCard — the org's messaging connection + Discord alert routing on
 * the Alerts page (relocated here from Settings).
 *
 * BOTH LENSES render the SAME shared <MessagingSettingsCard />. The community
 * lens used to hand-roll its own <GlassCard> — MessageSquare glyph,
 * <h2>Discord</h2>, bespoke copy — so the two workspaces looked like different
 * products for the same job. That fork is gone: the chrome is now literally one
 * component.
 *
 * What is still per-lens is the INTEGRATION LIST, and only that
 * (MESSAGING_PLATFORMS_BY_LENS in lib/approval/messaging-types):
 *   - brand     → Discord + Slack
 *   - community → Discord ONLY
 * Community is Discord-only on purpose. The endpoints behind these cards are
 * guarded by `requireBrandSession()`, which PREFERS a BRAND membership, so a
 * user leading both a brand and a community would be reading and mutating their
 * BRAND org's Slack connection from this COMMUNITY page (and the Slack OAuth
 * callback returns them to /brand/settings). Community also consumes no Slack
 * anywhere — every alerts consumer below hits /api/brand/messaging/discord/* —
 * so connecting one would route nothing. Full rationale, including the
 * pre-existing Discord-side hole this does NOT close, lives on
 * MESSAGING_PLATFORMS_BY_LENS.
 *
 * Both variants also get:
 *  - AlertsDigestToggle — the brand/community-WIDE "Daily Discord digest" bulk
 *    on/off control (org-kind-agnostic; same component, but the community
 *    variant hits /api/community/alerts/digest). It also owns the "Manage per
 *    creator" expandable list (AlertsDigestCreatorList) — the only per-creator
 *    digest control now that the creator-detail-page versions are gone (owner
 *    decision 2026-07-16).
 *  - AlertRoutingMatrix — the Phase-2 per-alert-type auto-ping grid plus the
 *    shared Wins channel picker (self-hiding until Discord is connected). The
 *    per-alert manual "Ping Discord" lives on each AlertCard. Discord-only,
 *    which is the other half of why the community lens gets no Slack.
 */
import { MessagingSettingsCard } from "@/components/brand/messaging/MessagingSettingsCard";
import { AlertsDigestToggle } from "./AlertsDigestToggle";
import { AlertRoutingMatrix } from "./AlertRoutingMatrix";
import { DiscordTrendingFeedSettings } from "./DiscordTrendingFeedSettings";
import type { AlertsVariant } from "./useUnreadAlerts";

interface AlertsDiscordCardProps {
  readonly variant: AlertsVariant;
}

export function AlertsDiscordCard({ variant }: AlertsDiscordCardProps) {
  return (
    <div className="space-y-6">
      <MessagingSettingsCard lens={variant} />

      <AlertsDigestToggle variant={variant} />

      <AlertRoutingMatrix />

      {/* Brand only. A community edits the same feed row from its Settings
          "Inspo channel" card, through requireCommunityLeader; this card's
          route is the brand-preferred requireBrandSession. */}
      {variant !== "community" && <DiscordTrendingFeedSettings />}
    </div>
  );
}
