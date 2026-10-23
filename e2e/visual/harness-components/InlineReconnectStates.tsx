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
import { ReconnectAccountsBanner } from "@/components/ReconnectAccountsBanner";

/**
 * Network stub, installed in the RENDER BODY rather than an effect — children
 * mount and fire their own fetches before any effect of ours would run, so an
 * effect installs it too late and the first paint is the empty state. Same
 * reasoning (and same shape) as OutstandReconnectStates.
 *
 * It answers two routes:
 *  - `/api/accounts` with ONE stale row, which is the case that grows the
 *    inline button. The two-stale case (link only, unchanged) is already
 *    covered by the outstand-reconnect-banner harness.
 *  - `/api/accounts/<id>/tiktok-creator-info` with the production failure
 *    shape, so the composer panel's error state is visible WITHOUT a seeded
 *    account. Pass `?accountId=` to hit the real endpoint instead.
 */
const ONE_STALE_ACCOUNT = [
  {
    id: "ca_stale_tiktok",
    platform: "TIKTOK",
    username: "writingwitheason",
    tokenExpired: true,
    campaignId: "harness-campaign",
  },
];

const STALE_CREATOR_INFO = {
  error:
    "TikTok API failed: The access token is invalid or not found in the request.",
  campaignId: "harness-campaign",
};

let stubInstalled = false;

function installFetchStub() {
  if (stubInstalled || typeof window === "undefined") return;
  stubInstalled = true;
  const real = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/tiktok-creator-info")) {
      return new Response(JSON.stringify(STALE_CREATOR_INFO), {
        status: 502,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.startsWith("/api/accounts")) {
      return new Response(JSON.stringify(ONE_STALE_ACCOUNT), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return real(input, init);
  }) as typeof window.fetch;
}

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

  installFetchStub();

  return (
    <div className="space-y-8">
      <Case title="Composer — TikTok panel on a stale account">
        <TikTokPostSettings
          accountId={accountId ?? "ca_stale_tiktok"}
          username="writingwitheason"
          settings={settings}
          onChange={setSettings}
        />
      </Case>

      <Case title="Site-wide banner — ONE stale account (grows the button)">
        {/* A dashed frame so an ABSENT banner is visibly absent rather than
            indistinguishable from a failed render. */}
        <div className="rounded-lg border border-dashed border-themed/20">
          <ReconnectAccountsBanner />
        </div>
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
