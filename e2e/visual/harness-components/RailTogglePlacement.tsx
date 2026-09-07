"use client";

/**
 * ⛳ WHERE THE BOOSTED / NORMAL TOGGLE SITS — the capture the last pass skipped.
 *
 * Owner, 2026-08-31, verbatim: *"For account selection on the Post Planner
 * slide out, this is where the Boosted vs Normal tab should be for social media
 * accounts selection"*, and *"Make sure selecting boosted versus normal posting
 * is on the posting flow"*.
 *
 * ⚠️ THIS EXISTS BECAUSE THE UNIT TESTS COULD NOT CATCH THE DEFECT. The
 * rail-filtering behaviour shipped with nine passing tests while the switch sat
 * a whole panel below the list it rewrites — every assertion about WHAT the
 * list contained was green, and none of them was about WHERE the control was.
 * The previous agent's own note: *"I did not read the planner slideout on
 * screen."*
 *
 * ⚠️ AND THE FIXTURE IS THE POINT. `boosted-differentiation.ts`'s deals hold
 * only `POST_FOR_ME` accounts, so filtering them to the boosted rail yields an
 * EMPTY list — a capture that cannot show the lists differing. The boosted deal
 * here deliberately holds BOTH: one admin-set partner handle (`provider:
 * "PARTNER"`, the display marker `accountMatchesRail` reads) and two of the
 * creator's own OAuth accounts. Flipping the switch must visibly swap one list
 * for the other.
 *
 *   ?state=slideout-boosted   planner slide-out, boosted deal (rail defaults on)
 *   ?state=slideout-normal    the same deal — click the toggle off in the shot
 *   ?state=slideout-plain     a NORMAL deal: no switch at all, only the note
 *   ?state=composer           the posting flow — walk to the accounts step
 *
 * Real components, stubbed transport. The route 404s in production.
 */
import { useSearchParams } from "next/navigation";
import { SessionProvider } from "next-auth/react";

import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import {
  NewVideoComposer,
  type ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";
import { PARTNER_PROVIDER } from "@/lib/connected-account/rails";

/** The admin-set partner handle. No OAuth token exists for it — the team posts it by hand. */
const PARTNER_ACCOUNT = {
  id: "acc-partner-1",
  platform: "INSTAGRAM",
  username: "sleepgummies.partner",
  tokenExpiresAt: null,
  provider: PARTNER_PROVIDER,
};

/** The creator's own accounts. A real token, so they publish through the API. */
const OWN_ACCOUNTS = [
  {
    id: "acc-own-1",
    platform: "INSTAGRAM",
    username: "deskdaily",
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
  },
  {
    // Deliberately INSTAGRAM again, not TikTok: a TikTok target mounts
    // `TikTokPostSettings`, which reads a per-platform settings payload this
    // harness's stub does not serve — it throws on an undefined array and the
    // whole capture becomes an error card. The rails are told apart by the
    // provider marker, never by the platform, so the mix proves nothing.
    id: "acc-own-2",
    platform: "INSTAGRAM",
    username: "deskdaily.uk",
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
  },
];

const BOOSTED_ACCOUNTS = [PARTNER_ACCOUNT, ...OWN_ACCOUNTS];

function jsonResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

/**
 * Nothing here reaches a database. Every read the surfaces make on mount is
 * answered with an empty-but-valid shape, so an unstubbed endpoint shows up as
 * a blank section rather than an unhandled rejection that blanks the capture.
 */
function installStubs(): void {
  if (typeof window === "undefined") return;
  const w = window as unknown as { __railStubbed?: boolean; EventSource: unknown };
  if (w.__railStubbed) return;
  w.__railStubbed = true;
  w.EventSource = class {
    onmessage: ((e: MessageEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    close(): void {}
  };
  // ⛳ THE UPLOADER IS STUBBED TOO, or `?state=composer` never arrives. The
  // composer's platforms step — the one that mounts the rail control — sits
  // BEHIND the video step, and that step only completes when
  // `uploadVideoFile` (lib/upload/video-upload.ts) gets a presign back and
  // finishes its PUT. Both are answered here: `/api/videos/presign` returns a
  // fake id and url, and `XMLHttpRequest` (what `xhrPut` uses) reports an
  // immediate 200. Without these the capture stops on "Upload a video to
  // continue" and proves nothing about the step after it.
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    if (url.includes("/api/credits")) {
      return jsonResponse({ balance: 400, credits: 400 });
    }
    if (url.includes("/api/videos/presign")) {
      return jsonResponse({ videoId: "vid-harness-1", uploadUrl: "https://stub.invalid/put" });
    }
    return jsonResponse({});
  }) as typeof window.fetch;
  class StubXhr {
    status = 200;
    responseText = "";
    upload = { onprogress: null as ((e: ProgressEvent) => void) | null };
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onabort: (() => void) | null = null;
    getResponseHeader(): string | null {
      return '"stub-etag"';
    }
    open(): void {}
    setRequestHeader(): void {}
    abort(): void {}
    send(): void {
      setTimeout(() => this.onload?.(), 0);
    }
  }
  (w as unknown as { XMLHttpRequest: unknown }).XMLHttpRequest = StubXhr;
}

const COMPOSER_CAMPAIGNS: ReadonlyArray<ComposerCampaign> = [
  {
    id: "camp-boosted",
    name: "Sleep Gummies (Boosted)",
    color: "#6366f1",
    fulfilment: "BOOSTED",
    connectedAccounts: BOOSTED_ACCOUNTS,
  } as unknown as ComposerCampaign,
  {
    id: "camp-normal",
    name: "Desk Daily",
    color: "#0f9d58",
    fulfilment: "NORMAL",
    connectedAccounts: OWN_ACCOUNTS,
  } as unknown as ComposerCampaign,
];

function slideoutProps(boosted: boolean) {
  const accounts = boosted ? BOOSTED_ACCOUNTS : OWN_ACCOUNTS;
  return {
    open: true,
    onClose: () => {},
    campaignId: boosted ? "camp-boosted" : "camp-normal",
    campaignName: boosted ? "Sleep Gummies (Boosted)" : "Desk Daily",
    campaignColor: boosted ? "#6366f1" : "#0f9d58",
    campaignAccounts: accounts,
    campaigns: [
      {
        id: boosted ? "camp-boosted" : "camp-normal",
        name: boosted ? "Sleep Gummies (Boosted)" : "Desk Daily",
        color: boosted ? "#6366f1" : "#0f9d58",
        connectedAccounts: accounts,
        brandId: null,
        requiredPlatforms: [],
        fulfilment: boosted ? ("BOOSTED" as const) : ("NORMAL" as const),
      },
    ],
    prefillDate: "2030-06-09",
    onPostCreated: () => {},
  } as unknown as React.ComponentProps<typeof PlannerSlideout>;
}

export function RailTogglePlacement() {
  const state = useSearchParams().get("state") ?? "slideout-boosted";
  installStubs();

  return (
    <SessionProvider
      session={
        {
          // `id` is NOT on NextAuth's base `Session["user"]` (`name` / `email` /
          // `image` only) - the app augments it, and components under this
          // harness read it. Cast to the prop's own type so the fixture matches
          // RUNTIME rather than the un-augmented base, without inventing a
          // second session shape for tests to drift against.
          user: { id: "user-1", email: "creator@example.com" },
          expires: "2999-01-01T00:00:00.000Z",
        } as unknown as React.ComponentProps<typeof SessionProvider>["session"]
      }
    >
      <ToastProvider>
        <main data-testid="rail-placement-harness">
          {state === "composer" ? (
            <div className="mx-auto max-w-3xl p-6">
              <NewVideoComposer
                campaigns={COMPOSER_CAMPAIGNS}
                onCreated={() => {}}
                onConnectAccounts={() => {}}
              />
            </div>
          ) : (
            <PlannerSlideout {...slideoutProps(state !== "slideout-plain")} />
          )}
        </main>
      </ToastProvider>
    </SessionProvider>
  );
}
