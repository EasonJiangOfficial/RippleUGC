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

/** The single ask row the stub serves. */
const HARNESS_ASK_ID = "harness-ask-1";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * The finished answer the poll returns, chosen by the question so one harness
 * page can show both states we need to look at:
 *
 *  - a subject the corpus has NOTHING for (`gardening`) renders the honest
 *    empty state: the agent says so first, then supplements from outside
 *    knowledge. See `ASK_EMPTY_CORPUS_NOTE` in lib/inspiration/ask.ts, which
 *    is the instruction this copy is a plausible product of.
 *  - anything else renders an ordinary research answer.
 */
function harnessAskAnswer(question: string) {
  if (/garden/i.test(question)) {
    return [
      "We have nothing filed under \"gardening\" yet, so this is not from our own trend index.",
      "",
      "Here is the best outside read I can give you, and treat it as a starting point rather than measured data:",
      "",
      "1. **Before and after in the first second.** A dead patch of lawn cutting straight to the repaired one. No intro, no greeting.",
      "2. **One tool, one job.** A single implement doing one visible task holds better than a full garden tour.",
      "3. **Seasonal timing.** Planting content peaks about two weeks before the local planting window, not during it.",
      "",
      "If you want this grounded in real numbers, ask again once we have indexed a few gardening creators, or point me at 3 accounts you want tracked and I will start there.",
    ].join("\n");
  }
  return [
    "Here is what is working for AI tool content this week.",
    "",
    "1. **The result before the tool.** The strongest openers show the finished output for about one second, then name the tool.",
    "2. **Screen capture over talking head.** Raw screen recordings held attention roughly 2x longer than a face on camera.",
    "3. **One workflow per video.** Videos that demonstrated a single task outperformed round-ups of 5 tools.",
    "",
    "The pattern under all three is the same: prove the outcome first, explain second.",
  ].join("\n");
}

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
    // The last question POSTed, so the poll can answer the question that was
    // actually asked. One id is enough: the double-submit check is precisely
    // that a second POST never happens.
    let lastQuestion = "";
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
      // Poll — GET /api/inspiration/ask/<id>. Checked BEFORE the two routes
      // below, which both match the collection path.
      if (url.includes("/api/inspiration/ask/")) {
        return json({
          id: HARNESS_ASK_ID,
          question: lastQuestion,
          status: "done",
          answer: harnessAskAnswer(lastQuestion),
          citations: [],
        });
      }
      if (url.includes("/api/inspiration/ask") && init?.method === "POST") {
        lastQuestion = String(
          (JSON.parse(String(init.body)) as { question?: string }).question ?? "",
        );
        return json({ id: HARNESS_ASK_ID, status: "pending", citations: [] });
      }
      // History list on mount.
      if (url.includes("/api/inspiration/ask")) {
        return json({ items: [], nextCursor: null });
      }
      // ⛔ Anything else under /api is REFUSED, not proxied: `.env.local`
      // points at production, so an unstubbed route is a live call.
      if (url.includes("/api/")) {
        return json({ error: `harness: unstubbed route ${url}` }, 501);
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
