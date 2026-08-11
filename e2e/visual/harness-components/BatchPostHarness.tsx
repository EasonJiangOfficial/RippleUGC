"use client";

/**
 * Visual harness for the REAL `components/posts/composer/BatchPostPanel.tsx` —
 * imported, not copied, so it cannot drift from the shipped component. Same
 * mechanism and the same reasoning as `BatchPlanHarness` next door; read that
 * file's header for why the stub is installed during render and why the panel
 * is DRIVEN (real file input, real buttons) rather than posed.
 *
 * ⚠️ NOTHING HERE UPLOADS AND NOTHING PUBLISHES. The uploader is replaced
 * through the panel's `runDeps` seam, and `POST /api/posts` is answered by the
 * stub — no request leaves the page.
 *
 * The two worlds are the two screens this epic added controls to:
 *   schedule — the approval hold (default ON) and the per-video UGC Deal.
 *   results  — the same batch after it committed, each row carrying the public
 *              review link that belongs to ITS file.
 */
import { useState } from "react";

import { BatchPostPanel } from "@/components/posts/composer/BatchPostPanel";
import type { BatchRunDeps } from "@/lib/planner/batch-plan-run";
import { PREMIUM_RAIL_CREDIT_COST } from "@/lib/plan/premium-rail";

export type BatchPostHarnessWorld =
  /** ② Schedule — 3 staged: the approval toggle and a deal picker per video. */
  | "schedule"
  /** ② Schedule — the deal is brand-owned, so there is no toggle to defeat. */
  | "brandManaged"
  /** ③ Results — committed, each row showing its own review link. */
  | "results";

interface World {
  readonly label: string;
  readonly files: number;
  readonly brandOwned: boolean;
  readonly run?: boolean;
}

const WORLDS: Record<BatchPostHarnessWorld, World> = {
  schedule: {
    label: "② Schedule — approval ON by default, one UGC Deal per video",
    files: 3,
    brandOwned: false,
  },
  brandManaged: {
    label: "② Schedule — a brand owns approval: stated, not offered",
    files: 3,
    brandOwned: true,
  },
  results: {
    label: "③ Results — every scheduled video carries its own review link",
    files: 3,
    brandOwned: false,
    run: true,
  },
};

function installStubFetch() {
  const real = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
    if (url.includes("/api/posts/premium-rail")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          plan: "PRO",
          planEligible: true,
          railAvailable: true,
          creditMetered: true,
          balanceCredits: 1000,
          requiredCredits: PREMIUM_RAIL_CREDIT_COST,
          accountStatus: "ACTIVE",
        }),
      } as unknown as Response;
    }
    const mint = /\/api\/posts\/([^/]+)\/review-link$/.exec(url);
    if (mint && init?.method === "POST") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          reviewLink: {
            state: "ACTIVE",
            url: `https://app.rippleugc.com/review/${mint[1]}b7c1e4a9f2d84c0e`,
            expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          },
          outcome: "KEPT",
        }),
      } as unknown as Response;
    }
    if (url.endsWith("/api/posts") && init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { videoId?: string };
      return {
        ok: true,
        status: 201,
        json: async () => ({ id: `post-${body.videoId ?? "x"}` }),
      } as unknown as Response;
    }
    return real(input, init);
  }) as typeof fetch;
}

/** Poll for a node rather than guessing a frame count — see BatchPlanHarness. */
function whenPresent(selector: string, then: (el: HTMLElement) => void): void {
  let tries = 0;
  const tick = () => {
    const el = document.querySelector<HTMLElement>(selector);
    if (el) {
      then(el);
      return;
    }
    if ((tries += 1) < 120) setTimeout(tick, 25);
  };
  setTimeout(tick, 25);
}

function seed(world: World) {
  whenPresent('[data-testid="batch-file-input"]', (el) => {
    const input = el as HTMLInputElement;
    const dt = new DataTransfer();
    for (let i = 0; i < world.files; i += 1) {
      dt.items.add(
        new File([new Uint8Array([0])], `IMG_011${i + 1}.MOV`, {
          type: "video/mp4",
        }),
      );
    }
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));

    whenPresent("[data-batch-continue]", (btn) => {
      btn.click();
      // Pick the batch's deal for real: with two deals the panel starts with
      // none chosen (and therefore no accounts), which is a legitimate state
      // but not the one under review.
      whenPresent('select[aria-label="UGC Deal"]', (sel) => {
        (sel as HTMLSelectElement).value = "c1";
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        if (world.run) whenPresent("[data-batch-post-run]", (b) => b.click());
      });
    });
  });
}

const HARNESS_RUN_DEPS: Partial<BatchRunDeps> = {
  uploadVideo: async (file) => ({ videoId: file.name.replace(/\W/g, "") }),
};

/**
 * INSTAGRAM ONLY, deliberately. A TikTok target needs per-account privacy
 * settings before the panel will run at all (`settingsGap`), so including one
 * would park every world on the schedule screen with the button disabled —
 * which is a real state, but not one of the three under review here.
 */
const ACCOUNTS = [
  {
    id: "acc-1",
    platform: "INSTAGRAM",
    username: "glow.skin",
    tokenExpiresAt: null,
  },
];

export function BatchPostHarness({
  world,
}: {
  readonly world: BatchPostHarnessWorld;
}) {
  const w = WORLDS[world];

  useState(() => {
    if (typeof window !== "undefined") {
      installStubFetch();
      seed(w);
    }
    return null;
  });

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-4xl">
        <h1 className="text-lg font-semibold text-themed">
          Harness: Batch post finished videos
        </h1>
        <p className="mt-1 text-control text-themed-dim">{w.label}</p>
        <BatchPostPanel
          campaigns={[
            {
              id: "c1",
              name: "Glow Skincare",
              defaultHashtags: "#glow #ugc",
              connectedAccounts: ACCOUNTS,
              brandId: w.brandOwned ? "brand-1" : null,
            },
            {
              id: "c2",
              name: "Northbound Coffee",
              defaultHashtags: "#northbound",
              connectedAccounts: ACCOUNTS,
              brandId: null,
            },
          ]}
          allowance={{ limit: 60, remaining: 60 }}
          runDeps={w.run ? HARNESS_RUN_DEPS : undefined}
          onBack={() => {}}
          onScheduled={() => {}}
          onConnectAccounts={() => {}}
        />
      </div>
    </div>
  );
}
