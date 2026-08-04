"use client";

/**
 * MessagingSettingsCard — the Messaging Integrations section of brand settings
 * (Auto Feedback). Hosts the Discord + Slack integration cards (connect state +
 * per-creator channel mapping). Rendered under the Post Approval card so the
 * brand connects a workspace right after picking DISCORD / SLACK mode.
 */

import { Plug } from "lucide-react";
import { GlassCard } from "@/components/ui/GlassCard";
import { MessagingIntegrationCard } from "@/components/brand/messaging/MessagingIntegrationCard";

export function MessagingSettingsCard() {
  return (
    <GlassCard>
      <div className="mb-6 flex items-center gap-3 border-b border-themed pb-4">
        <Plug className="h-5 w-5 text-[var(--color-primary)]" />
        <h2 className="text-heading-3 text-themed">Messaging Integrations</h2>
      </div>

      <p className="mb-4 text-body text-themed-muted">
        Connect Discord or Slack to review held posts where your team already
        works. Map each creator to the channel their posts should be sent to.
        Every creator&apos;s posts stay in their own channel.
      </p>

      <div className="space-y-4">
        <MessagingIntegrationCard platform="DISCORD" />
        <MessagingIntegrationCard platform="SLACK" />
      </div>
    </GlassCard>
  );
}
