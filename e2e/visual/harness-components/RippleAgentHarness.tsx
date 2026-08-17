"use client";

/**
 * Visual-verification harness for the REAL Ripple agent — `AskPanel` in
 * takeover mode, which is exactly what `components/help/HelpWidget.tsx` mounts
 * when the Ripple trigger is clicked. Not a copy, and not a mock of the
 * takeover: the same component, the same props, the same template picker.
 *
 * ⚠️ `.env.local` in this repo points at PRODUCTION, so `window.fetch` is
 * stubbed for every endpoint the panel touches on mount, inside a `useState`
 * initialiser so the stub is in place before the mount effect fires. Same
 * pattern and the same reason as AskPanelHarness.tsx.
 *
 * `access` is passed directly rather than resolved from `/api/user/plan`,
 * because that is how the real widget passes it too — the plan is fetched once
 * by the trigger and handed down (see AskPanelProps.access).
 */

import { useState } from "react";
import { AskPanel } from "@/components/inspiration/AskPanel";
import type { RippleAgentAccess } from "@/lib/agent/ripple-agent-route";
import type {
  HarnessAskCampaign,
  HarnessAskNiche,
} from "@/e2e/visual/fixtures/ask-suggestions";

export function RippleAgentHarness({
  access,
  campaigns,
  niches,
}: {
  access: RippleAgentAccess;
  campaigns: HarnessAskCampaign[];
  niches: HarnessAskNiche[];
}) {
  useState(() => {
    if (typeof window === "undefined") return null;
    const original = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.includes("/api/campaigns")) {
        return new Response(JSON.stringify(campaigns), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/api/inspiration/niches")) {
        return new Response(JSON.stringify({ niches }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/api/inspiration/ask")) {
        return new Response(JSON.stringify({ items: [], nextCursor: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return original(input as RequestInfo, init);
    }) as typeof window.fetch;
    return null;
  });

  return (
    <AskPanel
      access={access}
      takeover={{ open: true, onClose: () => {} }}
      onOpenFeedback={() => {}}
    />
  );
}
