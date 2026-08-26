"use client";

import { useState } from "react";
import { HelpWidget } from "@/components/help/HelpWidget";

/**
 * Visual-verification harness for the REAL Ripple agent — the actual
 * `components/help/HelpWidget` trigger opening the actual `AskPanel` takeover,
 * not a copy.
 *
 * Same fetch-stub pattern and same reason as `AskPanelHarness.tsx`: this repo's
 * `.env.local` points at PRODUCTION, so no request the agent makes may reach a
 * server. `window.fetch` is replaced inside a `useState` initialiser so the
 * stub is in place before the widget's plan lookup fires; everything it does
 * not recognise passes straight through.
 *
 * `isMax` is what `rippleAgentAccess` reads, so `plan="max"` renders the full
 * agent and `plan="free"` renders the help-only one with every research
 * command greyed. Those are the two states worth looking at.
 */
export function RippleAgentHarness({ plan }: { plan: "max" | "free" }) {
  useState(() => {
    if (typeof window === "undefined") return null;
    const original = window.fetch.bind(window);
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });

    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;

      if (url.includes("/api/user/plan")) return json({ isMax: plan === "max" });
      // Real rows, copied from the local database copy of production: the
      // campaigns of alejandrom.creator@gmail.com and platform niches. Empty
      // arrays hid the whole point of the suggestion row — the chips are
      // BUILT from these two lists (see buildAskSuggestions), so a harness
      // that returns none can only ever show the general fallback.
      if (url.includes("/api/campaigns"))
        return json(
          ["Phrasly", "Nexlev", "Halo AI", "Invo", "Replit"].map((name, i) => ({
            id: `harness-campaign-${i}`,
            name,
          })),
        );
      if (url.includes("/api/inspiration/niches"))
        return json({
          niches: ["Study", "Ai tool", "Finance", "Fitness"].map((name, i) => ({
            id: `harness-niche-${i}`,
            name,
          })),
        });

      // The help stream, in the exact SSE frames /api/help/chat emits.
      if (url.includes("/api/help/chat")) {
        const answer =
          "Open Accounts in the sidebar, press Connect next to TikTok, and approve the permissions on TikTok. The account shows as connected here once TikTok sends you back.";
        return new Response(
          `data: ${JSON.stringify({ content: answer })}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }

      // The research row, resolved on the first poll so the answer paints.
      if (/\/api\/inspiration\/ask\/[^/]+$/.test(url)) {
        return json({
          id: "harness-row",
          status: "done",
          answer:
            "Three hooks are carrying skincare this week.\n\n1. **The cold open.** No greeting, straight into the problem in frame one.\n2. **The count-down list.** \"Three things I stopped doing\" holds to the last beat.\n3. **The reveal delay.** The result is withheld until about eight seconds in.",
          citations: [],
        });
      }
      if (url.includes("/api/inspiration/ask")) {
        if (init?.method === "POST") return json({ id: "harness-row", citations: [] });
        return json({ items: [], nextCursor: null });
      }

      return original(input as RequestInfo, init);
    }) as typeof window.fetch;
    return null;
  });

  return (
    <div className="min-h-screen p-6">
      <p className="text-sm text-themed-muted">
        Ripple agent harness. The trigger is bottom right.
      </p>
      <HelpWidget />
    </div>
  );
}
