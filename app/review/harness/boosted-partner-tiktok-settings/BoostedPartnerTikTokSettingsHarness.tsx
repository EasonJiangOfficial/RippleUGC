"use client";

/**
 * The REAL `components/posts/TikTokPostSettings.tsx` mounted for a BOOSTED
 * (partner-managed) TikTok handle, so the panel the owner screenshotted can be
 * looked at after the fix.
 *
 * ── What was on screen before ───────────────────────────────────────────────
 *   TikTok settings unavailable for @easonjiangabc
 *   Account is not authenticated, please reconnect. Try reconnecting this
 *   account. If the error stays, the problem is on our side...
 *
 * A `provider: "PARTNER"` row has NO token, and a person posts it by hand from
 * the TikTok app, so "reconnect" was advice the creator could never follow.
 *
 * ── Fidelity ────────────────────────────────────────────────────────────────
 * Real component, stubbed transport (level 3 — e2e/visual/README.md). The stub
 * answers with the SAME shared table the route answers from
 * (`PARTNER_TIKTOK_PRIVACY_OPTIONS` / `AGGREGATOR_TIKTOK_PRIVACY_OPTIONS`), so
 * the option list on screen cannot drift from the one the server sends. What
 * this does NOT prove is the route's own PARTNER branch — that is covered by
 * `__tests__/api/tiktok-creator-info-partner.test.ts`.
 *
 * `?rail=aggregator` renders the Post-for-Me case beside it, which is the
 * point of comparison: a partner gets all four privacy levels, an aggregator
 * only the two its API can actually honour.
 *
 * `?theme=dark` wraps the tree in `.dark` SERVER-SIDE — a post-load
 * `classList.add("dark")` is reverted by the theme provider on boot.
 */
import { useState } from "react";

import {
  TikTokPostSettings,
  DEFAULT_TIKTOK_SETTINGS,
  type TikTokSettings,
} from "@/components/posts/TikTokPostSettings";
import {
  PARTNER_TIKTOK_PRIVACY_OPTIONS,
  AGGREGATOR_TIKTOK_PRIVACY_OPTIONS,
} from "@/lib/providers/placeholder-token";

const ACCOUNT_ID = "harness-partner-tiktok";
const USERNAME = "easonjiangabc";

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

export function BoostedPartnerTikTokSettingsHarness({
  dark,
  aggregator,
}: {
  dark: boolean;
  aggregator: boolean;
}) {
  // Patched during the first render, i.e. before the panel's own effect fires.
  useState(() => {
    if (typeof window === "undefined") return null;
    window.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes("tiktok-creator-info")) {
        return json({
          creatorAvatarUrl: null,
          creatorUsername: USERNAME,
          creatorNickname: "Eason",
          privacyLevelOptions: aggregator
            ? AGGREGATOR_TIKTOK_PRIVACY_OPTIONS.POST_FOR_ME
            : PARTNER_TIKTOK_PRIVACY_OPTIONS,
          commentDisabled: false,
          duetDisabled: false,
          stitchDisabled: false,
          maxVideoPostDurationSec: null,
        });
      }
      return json({});
    }) as typeof window.fetch;
    return null;
  });

  const [settings, setSettings] = useState<TikTokSettings>(DEFAULT_TIKTOK_SETTINGS);

  return (
    <div className={dark ? "dark" : undefined}>
      <div className="min-h-screen bg-[var(--background)]">
        <div className="mx-auto max-w-[640px] p-6 space-y-4">
          <h1 className="text-lg font-semibold text-themed">
            Advanced settings {aggregator ? "(Post for Me)" : "(Boosted)"}
          </h1>
          <TikTokPostSettings
            accountId={ACCOUNT_ID}
            username={USERNAME}
            settings={settings}
            onChange={setSettings}
          />
        </div>
      </div>
    </div>
  );
}
