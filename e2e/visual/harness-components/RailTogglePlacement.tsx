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
import { useEffect, useState } from "react";

import { ToastProvider } from "@/lib/toast-context";
import { PlannerSlideout } from "@/components/posts/PlannerSlideout";
import {
  NewVideoComposer,
  type ComposerCampaign,
} from "@/components/posts/composer/NewVideoComposer";
import { PARTNER_PROVIDER } from "@/lib/connected-account/rails";

/** Admin-set partner handles. No OAuth tokens exist — Swello publishes them. */
const PARTNER_ACCOUNTS = [
  {
    id: "acc-partner-instagram",
    platform: "INSTAGRAM",
    username: "sleepgummies.partner",
    tokenExpiresAt: null,
    provider: PARTNER_PROVIDER,
    swelloInstagramAvailable: true,
    swelloFacebookCrosspostAvailable: true,
    boostedFacebookCrosspost: true,
  },
  {
    id: "acc-partner-tiktok",
    platform: "TIKTOK",
    username: "sleepgummies.tiktok",
    tokenExpiresAt: null,
    provider: PARTNER_PROVIDER,
    swelloTikTokDefaultsAvailable: true,
  },
  {
    id: "acc-partner-youtube",
    platform: "YOUTUBE",
    username: "Sleep Gummies",
    tokenExpiresAt: null,
    provider: PARTNER_PROVIDER,
    swelloYouTubeDefaultsAvailable: true,
  },
];

/** The creator's own accounts. A real token, so they publish through the API. */
const OWN_ACCOUNTS = [
  {
    id: "acc-own-instagram",
    platform: "INSTAGRAM",
    username: "deskdaily",
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
  },
  {
    id: "acc-own-tiktok",
    platform: "TIKTOK",
    username: "deskdaily.tiktok",
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
  },
  {
    id: "acc-own-youtube",
    platform: "YOUTUBE",
    username: "Desk Daily",
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
  },
  {
    id: "acc-own-facebook",
    platform: "FACEBOOK",
    username: "Desk Daily Page",
    tokenExpiresAt: null,
    provider: "POST_FOR_ME",
  },
];

const BOOSTED_ACCOUNTS = [...PARTNER_ACCOUNTS, ...OWN_ACCOUNTS];

type CapturedSubmission = {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
};

const CAPTURE_EVENT = "ripple:rail-harness-submission";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Nothing here reaches a database. Every read the surfaces make on mount is
 * answered with an empty-but-valid shape, so an unstubbed endpoint shows up as
 * a blank section rather than an unhandled rejection that blanks the capture.
 */
function installStubs(): void {
  if (typeof window === "undefined") return;
  const w = window as unknown as {
    __railStubbed?: number;
    EventSource: unknown;
  };
  if (w.__railStubbed === 2) return;
  w.__railStubbed = 2;
  let uploadSequence = 0;
  let postSequence = 0;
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
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    const path = new URL(url, window.location.origin).pathname;
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = null;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body) as unknown;
      } catch {
        body = init.body;
      }
    }
    if (method !== "GET" && path.startsWith("/api/posts")) {
      window.dispatchEvent(
        new CustomEvent<CapturedSubmission>(CAPTURE_EVENT, {
          detail: { method, path, body },
        }),
      );
    }
    if (url.includes("/api/credits")) {
      return jsonResponse({ balance: 400, credits: 400 });
    }
    if (url.includes("/api/videos/presign")) {
      uploadSequence += 1;
      return jsonResponse({
        videoId: `vid-harness-${uploadSequence}`,
        uploadUrl: `https://stub.invalid/put/${uploadSequence}`,
      });
    }
    if (path.includes("/tiktok-creator-info")) {
      return jsonResponse({
        creatorAvatarUrl: null,
        creatorUsername: "deskdaily.tiktok",
        creatorNickname: "Desk Daily",
        privacyLevelOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY"],
        commentDisabled: false,
        duetDisabled: false,
        stitchDisabled: false,
        maxVideoPostDurationSec: 600,
      });
    }
    if (path === "/api/creator/editors") {
      return jsonResponse({
        sendClips: {
          allowed: false,
          hasAssignedEditor: false,
          editorName: null,
          label: "Send clips to an editor",
          editors: [],
          defaultEditorUserId: null,
          poolEligible: false,
        },
        autoEditing: { enabled: false },
        remainingPostsToday: null,
      });
    }
    if (path === "/api/editing/requests") {
      return jsonResponse({ requests: [] });
    }
    if (path === "/api/posts/draft") {
      postSequence += 1;
      return jsonResponse({ id: `post-harness-${postSequence}` }, 201);
    }
    if (path === "/api/posts/batch-plan") {
      const request = body as { items?: Array<{ ref?: string }> } | null;
      const outcomes = (request?.items ?? []).map((item) => {
        postSequence += 1;
        return {
          ref: item.ref,
          status: "planned",
          postId: `post-harness-${postSequence}`,
        };
      });
      return jsonResponse({ outcomes }, 201);
    }
    if (path === "/api/posts" && method === "POST") {
      postSequence += 1;
      return jsonResponse({ id: `post-harness-${postSequence}` }, 201);
    }
    return jsonResponse({ ok: true });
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
  const [submissions, setSubmissions] = useState<
    ReadonlyArray<CapturedSubmission>
  >([]);
  installStubs();

  useEffect(() => {
    const capture = (event: Event) => {
      const detail = (event as CustomEvent<CapturedSubmission>).detail;
      setSubmissions((current) => [...current, detail]);
    };
    window.addEventListener(CAPTURE_EVENT, capture);
    return () => window.removeEventListener(CAPTURE_EVENT, capture);
  }, []);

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
            <div className="mx-auto grid max-w-6xl gap-6 p-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
              <div>
                <NewVideoComposer
                  campaigns={COMPOSER_CAMPAIGNS}
                  onCreated={() => {}}
                  onConnectAccounts={() => {}}
                  editingAvailable={false}
                />
              </div>
              <aside
                className="h-fit rounded-2xl border border-slate-200 bg-white p-4 shadow-sm lg:sticky lg:top-6"
                data-testid="rail-harness-submissions"
              >
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-sm font-semibold text-slate-900">
                    Mock submissions
                  </h2>
                  <button
                    type="button"
                    className="text-xs font-medium text-indigo-600"
                    onClick={() => setSubmissions([])}
                  >
                    Clear
                  </button>
                </div>
                <p className="mt-1 text-xs leading-5 text-slate-500">
                  Local transport only. Use this payload to verify each
                  video&apos;s rail, accounts, settings, and assigned time.
                </p>
                <pre className="mt-3 max-h-[70vh] overflow-auto whitespace-pre-wrap rounded-xl bg-slate-950 p-3 text-[11px] leading-5 text-slate-100">
                  {submissions.length
                    ? JSON.stringify(submissions, null, 2)
                    : "Complete Post or Plan to capture its request."}
                </pre>
              </aside>
            </div>
          ) : (
            <PlannerSlideout {...slideoutProps(state !== "slideout-plain")} />
          )}
        </main>
      </ToastProvider>
    </SessionProvider>
  );
}
