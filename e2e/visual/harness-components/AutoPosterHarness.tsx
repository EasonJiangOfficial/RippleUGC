"use client";

/**
 * Visual harness for the REAL Auto Poster page — imported, not copied, so this
 * can never drift from what ships.
 *
 * The page is auth-gated and data-driven, so the only thing between it and a
 * screenshot is transport. This wrapper installs a deterministic stub `fetch`
 * DURING RENDER (React runs a parent's render body before any child's effect,
 * which is when the page fires its mount-time `/api/campaigns`, `/api/posts`
 * and `/api/user/plan` calls) and stubs `useCreatorOnboardingRoadmap` is NOT
 * needed — that hook goes through the same stubbed `fetch`.
 *
 * Which world it renders is chosen by the `?world=` query param, so one route
 * captures the populated page, the first-run checklist and the empty-queue
 * strip without three near-identical files.
 */

import { useState } from "react";
import AutoPosterPage from "@/app/posts/create/page";
import { priceCredits } from "@/lib/credits/rates";
import {
  HARNESS_WORLDS,
  type HarnessWorldName,
} from "@/e2e/visual/fixtures/auto-poster";

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

/**
 * Minimal XHR stand-in so the REAL `uploadVideoFile` can complete.
 *
 * The uploader deliberately uses XHR rather than `fetch` (fetch exposes no
 * upload progress), so a fetch stub alone leaves the Post path stuck on step ①
 * and the "mid-flow" screenshots would be impossible to reach through the real
 * control. This answers any PUT as an immediate 200 — nothing is written
 * anywhere, and it only exists inside this dev-only harness route.
 */
function installStubXhr() {
  /** The exact surface `xhrPut` (lib/upload/multipart-upload.ts) touches. */
  class StubXhr {
    private listeners = new Map<string, Set<(e: unknown) => void>>();
    readonly upload = {
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    status = 200;
    responseText = "";
    addEventListener(type: string, fn: (e: unknown) => void) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type)!.add(fn);
    }
    removeEventListener(type: string, fn: (e: unknown) => void) {
      this.listeners.get(type)?.delete(fn);
    }
    getResponseHeader() {
      return '"stub-etag"';
    }
    open() {}
    setRequestHeader() {}
    abort() {}
    send() {
      setTimeout(() => {
        for (const fn of this.listeners.get("load") ?? []) fn(new Event("load"));
      }, 0);
    }
  }
  (window as unknown as { XMLHttpRequest: unknown }).XMLHttpRequest = StubXhr;
}

function installStubFetch(world: HarnessWorldName) {
  const w = HARNESS_WORLDS[world];
  const realFetch = window.fetch.bind(window);
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    const pathOnly = url.split("?")[0];

    // ─── Campaigns TAB (PRD §4-rev D10) ──────────────────────────────────
    // `CampaignsPageContent` fires four more campaign/post endpoints than the
    // page itself does. These MUST be matched before the generic
    // `/api/campaigns` branch below, which would otherwise answer
    // `?archived=1` with the LIVE campaign list — every campaign would render
    // twice, once as "deactivated", and the screenshot would be of a bug in
    // the harness rather than of the tab.
    if (url.includes("archived=1")) return jsonResponse([]);
    if (pathOnly === "/api/campaigns/limit") {
      return jsonResponse({ limit: null, used: (w.campaigns as unknown[]).length });
    }
    if (pathOnly === "/api/campaigns/joinable") {
      return jsonResponse({ campaigns: [] });
    }
    if (pathOnly === "/api/posts/graph-data") return jsonResponse([]);

    // ⛳ THE CREDIT BALANCE, so the rail control and the cost notes can render
    // a real figure. `PremiumPostCostNote` / `PostRailChoice` gate on
    // `metered` and read `postCostCredits` as the PER-PLATFORM unit price —
    // read from the rate table here, never restated as a literal.
    if (pathOnly === "/api/credits/balance") {
      return jsonResponse({
        metered: true,
        plan: "PRO",
        balanceCredits: 50,
        monthlyAllotmentCredits: 100,
        postCostCredits: priceCredits("PREMIUM_POST", 1),
        editCostCredits: priceCredits("EDIT", 1),
        accountStatus: "ACTIVE",
        currentCycleKey: "2026-08",
        lowBalance: false,
      });
    }
    // Planner earnings calendar: only the `earnings` world is admitted by the
    // Finances guard; every other world answers like a refused user.
    if (pathOnly === "/api/creator/finances-access") {
      return jsonResponse({ open: "finances" in w && w.finances != null });
    }
    if (pathOnly === "/api/finances" && "finances" in w) {
      // A function answers each read for its own window (month-aware).
      const f = w.finances;
      return jsonResponse(typeof f === "function" ? f(url) : f);
    }
    if (url.includes("/api/campaigns")) return jsonResponse(w.campaigns);
    if (url.includes("/api/posts/draft")) return jsonResponse({ id: "draft-1" });
    if (url.includes("/api/videos/presign")) {
      return jsonResponse({ videoId: "vid-new", uploadUrl: "https://stub.invalid/put" });
    }
    // A SINGLE post (the row slide-out's GET) — must not answer with the list,
    // and must carry the DETAIL shape. The list rows are a narrower payload:
    // the slide-out reads `targets[].status`, `campaign`, `logs`, `revenue`
    // and more, and a missing `status` alone is enough to crash it
    // (`statusLabel` does `status.replace(...)`).
    if (/\/api\/posts\/[^/]+$/.test(pathOnly)) {
      const id = pathOnly.split("/").pop();
      const found =
        (w.posts as Record<string, unknown>[]).find((p) => p.id === id) ??
        (w.posts as Record<string, unknown>[])[0];
      if (!found) return jsonResponse({});
      const campaign = (w.campaigns as Record<string, unknown>[]).find(
        (c) => c.id === found.campaignId,
      );
      return jsonResponse({
        ...found,
        script: null,
        hashtags: null,
        rejectionReason: null,
        createdAt: new Date().toISOString(),
        warmupScheduled: false,
        videoUrl: null,
        campaign: campaign
          ? {
              id: campaign.id,
              name: campaign.name,
              color: campaign.color,
              defaultHashtags: campaign.defaultHashtags,
              connectedAccounts: campaign.connectedAccounts,
            }
          : null,
        targets: (
          (found.targets as { connectedAccount?: { platform?: string } }[]) ?? []
        ).map((t, i) => ({
          id: `tgt-${i}`,
          status: "SCHEDULED",
          publishedAt: null,
          viewCount: null,
          platformPostId: null,
          connectedAccount: {
            id: `acc-${i}`,
            platform: t.connectedAccount?.platform ?? "TIKTOK",
            username: "sunnyhaul",
          },
          metrics: null,
          tiktokPrivacyLevel: null,
          tiktokAllowComment: true,
          tiktokAllowDuet: true,
          tiktokAllowStitch: true,
          tiktokIsBrandOrganic: false,
          tiktokIsBrandedContent: false,
          igTrialReelType: null,
          ...t,
        })),
        totalViews: 0,
        revenue: null,
        logs: [],
      });
    }
    if (url.includes("/api/posts")) return jsonResponse(w.posts);
    if (url.includes("/api/user/plan")) return jsonResponse(w.plan);
    if (url.includes("/tiktok-creator-info")) {
      // TikTokPostSettings reads `info.privacyLevelOptions.includes(...)`
      // directly, so a shapeless 200 crashes the Advanced settings expander.
      return jsonResponse({
        creatorAvatarUrl: null,
        creatorUsername: "sunnyhaul",
        creatorNickname: "Sunny Haul",
        privacyLevelOptions: [
          "PUBLIC_TO_EVERYONE",
          "MUTUAL_FOLLOW_FRIENDS",
          "SELF_ONLY",
        ],
        commentDisabled: false,
        duetDisabled: false,
        stitchDisabled: false,
        maxVideoPostDurationSec: 600,
      });
    }
    if (url.includes("/api/inspiration/trending")) return jsonResponse(w.trending);
    if (url.includes("/api/creator/onboarding-roadmap")) {
      // Fully onboarded: nothing is nav-locked and the workspace hub self-hides.
      return jsonResponse({
        steps: [
          { id: "campaign", title: "Set up your campaign", description: "", href: "/campaigns", completed: true, skipped: false },
          // "drive" was removed 2026-08-08 with the Google Drive onboarding
          // requirement — 5 steps became 4.
          { id: "accounts", title: "Connect your accounts", description: "", href: "/posts/create?accounts=1", completed: true, skipped: false },
          { id: "plan", title: "Open your planner", description: "", href: "/posts/create?tab=planner", completed: true, skipped: false },
          { id: "publish", title: "Publish your first video", description: "", href: "/posts/create?tab=new", completed: true, skipped: false },
        ],
        trail: [],
        done: 4,
        total: 4,
        pct: 100,
        nextStep: null,
        focusMode: false,
        requiresDrive: false,
        driveLinked: true,
        effectivePlan: "PRO",
      });
    }
    if (pathOnly === "/api/accounts") {
      // A world may declare this list outright — the no-campaign world has to,
      // because its accounts are reachable through NO campaign relation.
      if (w.accounts) {
        return jsonResponse(
          (w.accounts as Record<string, unknown>[]).map((a) => ({
            ...a,
            tokenExpired: false,
            postCount: 24,
            campaigns: [],
            createdAt: new Date().toISOString(),
          })),
        );
      }
      // A BARE ARRAY — that is what the real route returns and what
      // AccountsContent's `safeJson<ConnectedAccount[]>` expects. Wrapping it
      // in `{ accounts: [...] }` crashes the modal on `accounts.map`.
      const seen = new Set<string>();
      const accounts = (
        w.campaigns as { connectedAccounts?: Record<string, unknown>[] }[]
      )
        .flatMap((c) => c.connectedAccounts ?? [])
        .filter((a) => {
          const id = String(a.id);
          if (seen.has(id)) return false;
          seen.add(id);
          return true;
        })
        .map((a) => ({
          ...a,
          tokenExpired: false,
          postCount: 24,
          campaigns: [],
          createdAt: new Date().toISOString(),
        }));
      return jsonResponse(accounts);
    }
    // Anything else answers with an EMPTY-BUT-WELL-SHAPED payload rather than
    // a bare `{}`. That distinction is load-bearing: `CreatorWorkspaceHub`
    // mounts `MyTodosCard`, which does `todos.filter(...)` on a 200 body, so a
    // shapeless `{}` crashes the whole page into its error boundary and the
    // screenshot becomes a picture of a crash instead of the page. (Worth
    // noting separately: that card is not defensive about a malformed 200 —
    // out of scope here, but real.)
    if (url.startsWith("/api/")) {
      return jsonResponse({ todos: [], goals: [], summaries: [], items: [] });
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
}

export function AutoPosterHarness({ world }: { readonly world: HarnessWorldName }) {
  // Runs exactly once, in the first render of this parent — before the page
  // mounts and fires its own fetches.
  useState(() => {
    if (typeof window !== "undefined") {
      installStubFetch(world);
      installStubXhr();
    }
    return null;
  });

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <AutoPosterPage />
    </div>
  );
}
