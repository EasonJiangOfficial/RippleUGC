"use client";

/**
 * The REAL components, in the states that carry the inline Reconnect control.
 * A copy would be free to drift; these are the ones that ship.
 */

import { useState } from "react";
import {
  TikTokPostSettings,
  DEFAULT_TIKTOK_SETTINGS,
  type TikTokSettings,
} from "@/components/posts/TikTokPostSettings";
import { AccountReconnectBanner } from "@/components/posts/AccountReconnectBanner";

const SESSION_INVALIDATED_LOG = [
  {
    level: "ERROR",
    message:
      "Failed to post to TikTok: Error validating access token: the session has been invalidated.",
  },
];

function Case({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-themed/50">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function InlineReconnectHarness({
  accountId,
}: {
  accountId: string | null;
}) {
  const [settings, setSettings] = useState<TikTokSettings>(
    DEFAULT_TIKTOK_SETTINGS,
  );

  return (
    <div className="space-y-8">
      <Case title="Composer — TikTok panel, live account">
        {accountId ? (
          <TikTokPostSettings
            accountId={accountId}
            username="writingwitheason"
            settings={settings}
            onChange={setSettings}
          />
        ) : (
          <p className="text-xs text-themed/50">
            Add <code>?accountId=</code> to see this one.
          </p>
        )}
      </Case>

      <Case title="Post detail — reconnect notice, platform known">
        <AccountReconnectBanner
          logs={SESSION_INVALIDATED_LOG}
          reconnectPlatform="TIKTOK"
          campaignId="harness-campaign"
        />
      </Case>

      <Case title="Post detail — reconnect notice, platform ambiguous (link, as before)">
        <AccountReconnectBanner logs={SESSION_INVALIDATED_LOG} />
      </Case>
    </div>
  );
}
