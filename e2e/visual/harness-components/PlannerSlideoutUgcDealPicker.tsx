"use client";

/**
 * Visual harness for the REAL `components/posts/PlannerSlideout.tsx` — the
 * "UGC Deal" campaign picker (`needsCampaignPicker` branch, 2026-08-10).
 *
 * The fixture is the ONE state jsdom cannot judge: a compose form with NO
 * pre-bound campaign, so the branch renders a Radix `Select` whose content is
 * PORTALLED to `document.body` while the slide-out panel is ALSO portalled to
 * `document.body` at `z-[101]`. jsdom has no layout and no paint, so a jsdom
 * test sees the listbox in the DOM and calls it open; a browser sees it
 * painted BEHIND the panel. Only a real browser can tell those apart — see
 * `e2e/visual/ugc-deal-dropdown.spec.ts`.
 *
 * Imported, not copied (fidelity level 3 in `e2e/visual/README.md`).
 * `window.fetch` is stubbed for the handful of endpoints the mounted tree
 * touches; nothing here reaches a real endpoint or the (production) database.
 */
import { useState } from "react";
import { SessionProvider } from "next-auth/react";
import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    json: async () => body,
  } as unknown as Response;
}

const CAMPAIGNS = [
  {
    id: "camp-glow",
    name: "Glow Serum — Spring",
    color: "#3b82f6",
    defaultHashtags: "#glow #skincare",
    connectedAccounts: [
      {
        id: "acct-ig",
        platform: "INSTAGRAM",
        username: "harness_creator",
        boostedFacebookCrosspost: null, tokenExpiresAt: null,
      },
    ],
  },
  {
    id: "camp-hydra",
    name: "Hydra Mist — Always On",
    color: "#f59e0b",
    defaultHashtags: "#hydration",
    connectedAccounts: [
      {
        id: "acct-tt",
        platform: "TIKTOK",
        username: "harness_creator",
        boostedFacebookCrosspost: null, tokenExpiresAt: null,
      },
    ],
  },
  {
    id: "camp-night",
    name: "Night Repair — Q3",
    color: "#a855f7",
    defaultHashtags: "#nightroutine",
    connectedAccounts: [
      {
        id: "acct-yt",
        platform: "YOUTUBE",
        username: "harness_creator",
        boostedFacebookCrosspost: null, tokenExpiresAt: null,
      },
    ],
  },
];

function installStubFetch() {
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    if (url.includes("/api/user/plan")) return jsonResponse({ isPro: true });
    // TikTokPostSettings reads `info.privacyLevelOptions.length` unguarded
    // (components/posts/TikTokPostSettings.tsx:300), so a bare `{}` here trips
    // its SectionErrorBoundary and fills the console with noise unrelated to
    // what this harness is for. Shape the payload.
    if (url.includes("/tiktok-creator-info")) {
      return jsonResponse({
        creatorNickname: "Harness Creator",
        creatorUsername: "harness_creator",
        creatorAvatarUrl: null,
        privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
        commentDisabled: false,
        duetDisabled: false,
        stitchDisabled: false,
        maxVideoPostDurationSec: 600,
      });
    }
    return jsonResponse({});
  }) as typeof fetch;
}

export function PlannerSlideoutUgcDealPicker() {
  useState(() => {
    if (typeof window !== "undefined") installStubFetch();
    return null;
  });

  const session = {
    user: {
      id: "harness-creator",
      name: "Harness Creator",
      email: "harness-creator@example.invalid",
    },
    expires: "2099-01-01T00:00:00.000Z",
  };

  return (
    <SessionProvider session={session as never}>
      <ToastProvider>
        <div className="min-h-screen surface-page">
          <PlannerSlideout
            open
            onClose={() => {}}
            campaignId=""
            campaignName=""
            campaignColor="#3b82f6"
            campaignAccounts={[]}
            campaigns={CAMPAIGNS}
            prefillDate={new Date(
              Date.now() + 2 * 24 * 60 * 60 * 1000,
            ).toISOString()}
            onPostCreated={() => {}}
            onPostUpdated={() => {}}
          />
        </div>
      </ToastProvider>
    </SessionProvider>
  );
}
