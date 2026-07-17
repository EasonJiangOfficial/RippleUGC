"use client";

/**
 * AlertsDiscordCard — the org's messaging connection + Discord alert routing on
 * the Alerts page (relocated here from Settings).
 *
 * Brand: the full Messaging Integrations card (Discord + Slack) so the
 * post-approval routing UI travels intact — nothing regresses, it just lives on
 * the surface that shows the alerts now.
 * Community: the Discord connection card (its per-member digest routing).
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
import { MessageSquare } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { MessagingSettingsCard } from "@/components/brand/messaging/MessagingSettingsCard";
import { MessagingIntegrationCard } from "@/components/brand/messaging/MessagingIntegrationCard";
import { AlertsDigestToggle } from "./AlertsDigestToggle";
import { AlertRoutingMatrix } from "./AlertRoutingMatrix";
import type { AlertsVariant } from "./useUnreadAlerts";

interface AlertsDiscordCardProps {
  readonly variant: AlertsVariant;
}

export function AlertsDiscordCard({ variant }: AlertsDiscordCardProps) {
  return (
    <div className="space-y-6">
      {variant === "brand" ? (
        <MessagingSettingsCard />
      ) : (
        <GlassCard>
          <div className="mb-2 flex items-center gap-3 border-b border-themed pb-4">
            <MessageSquare className="h-5 w-5 text-indigo-500 dark:text-indigo-400" />
            <h2 className="text-base font-semibold text-themed">Discord</h2>
          </div>
          <p className="mb-4 text-sm text-themed-muted">
            Connect your community&apos;s Discord to send members their{" "}
            <span className="font-medium text-themed">daily digest</span> and to
            route alerts. Map each member to their own channel below.
          </p>
          <MessagingIntegrationCard platform="DISCORD" />
        </GlassCard>
      )}

      <AlertsDigestToggle variant={variant} />

      <AlertRoutingMatrix />
    </div>
  );
}
