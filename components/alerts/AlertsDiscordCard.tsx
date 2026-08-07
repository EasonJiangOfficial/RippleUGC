"use client";

/**
 * AlertsDiscordCard — the org's messaging connection + Discord alert routing on
 * the Alerts page (relocated here from Settings).
 *
 * BOTH LENSES render the SAME shared <MessagingSettingsCard /> (Discord +
 * Slack). The community lens used to hand-roll its own GlassCard — a
 * MessageSquare glyph, an <h2>Discord</h2>, bespoke copy, and ONLY the Discord
 * integration — so it had different chrome AND no route to Slack at all.
 *
 * Checked before converging (2026-08): every endpoint behind these cards —
 * GET/PUT/DELETE /api/brand/messaging/[platform]/{channels,available-channels,
 * feedback-channel} and GET /api/oauth/{discord,slack} — is guarded by the same
 * `requireBrandSession` for BOTH platforms and none of them call
 * `blockIfCommunityOrg`. `requireBrandSession` is `requireOrgSession()` with no
 * org-kind filter, so a COMMUNITY org resolves exactly as it already does for
 * the Discord card this lens has always rendered. There is therefore no
 * server-side gate that would 403 a community leader on Slack, and no reason to
 * withhold it from the card. Only the intro sentence differs (community orgs
 * are metrics-only and have no Post Approval card, so the brand's "review held
 * posts" wording would be untrue there).
 *
 * Both variants also get:
 *  - AlertsDigestToggle — the brand/community-WIDE "Daily Discord digest" bulk
 *    on/off control (org-kind-agnostic; same component, same endpoint for both
 *    variants since the digest worker already serves both org kinds). It also
 *    owns the "Manage per creator" expandable list (AlertsDigestCreatorList)
 *    — the only per-creator digest control now that the creator-detail-page
 *    versions are gone (owner decision 2026-07-16).
 *  - AlertRoutingMatrix — the Phase-2 per-alert-type auto-ping grid plus the
 *    shared Wins channel picker (self-hiding until Discord is connected). The
 *    per-alert manual "Ping Discord" lives on each AlertCard.
 */
import { MessagingSettingsCard } from "@/components/brand/messaging/MessagingSettingsCard";
import { AlertsDigestToggle } from "./AlertsDigestToggle";
import { AlertRoutingMatrix } from "./AlertRoutingMatrix";
import type { AlertsVariant } from "./useUnreadAlerts";

interface AlertsDiscordCardProps {
  readonly variant: AlertsVariant;
}

/**
 * Community intro copy. A COMMUNITY org is metrics-only (no Post Approval
 * card), so the shared card's default "review held posts" sentence would be
 * untrue here — this describes what a community leader actually connects a
 * workspace FOR.
 */
const COMMUNITY_DESCRIPTION = (
  <>
    Connect your community&apos;s Discord or Slack to send members their{" "}
    <span className="font-medium text-themed">daily digest</span> and to route
    alerts. Map each member to their own channel below.
  </>
);

export function AlertsDiscordCard({ variant }: AlertsDiscordCardProps) {
  return (
    <div className="space-y-6">
      <MessagingSettingsCard
        description={variant === "brand" ? undefined : COMMUNITY_DESCRIPTION}
      />

      <AlertsDigestToggle variant={variant} />

      <AlertRoutingMatrix />
    </div>
  );
}
