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
      <div className="flex items-center gap-3 mb-6 pb-4 border-b border-themed">
        <Plug className="h-5 w-5 text-indigo-500 dark:text-indigo-400" />
        <h2 className="text-base font-semibold text-themed">
          Messaging Integrations
        </h2>
      </div>

      <p className="text-sm text-themed-muted mb-4">
        Connect Discord or Slack to review held posts where your team already
        works. Map each creator to the channel their posts should be sent to —
        every creator&apos;s posts stay in their own channel.
      </p>

      <div className="space-y-4">
        <MessagingIntegrationCard platform="DISCORD" />
        <MessagingIntegrationCard platform="SLACK" />
      </div>
    </GlassCard>
  );
}
