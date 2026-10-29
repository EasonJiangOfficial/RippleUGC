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
 *   schedule — the approval hold (default OFF since owner 2026-10-22) and the
 *              per-video UGC Deal.
 *   results  — the same batch after it committed, each row carrying the public
 *              review link that belongs to ITS file.
 */
import { useState } from "react";

import { BatchPostPanel } from "@/components/posts/composer/BatchPostPanel";
import type { BatchRunDeps } from "@/lib/planner/batch-plan-run";

export type BatchPostHarnessWorld =
  /** ② Schedule — 3 staged: the approval toggle and a deal picker per video. */
  | "schedule"
  /** ② Schedule — the deal is brand-owned, so there is no toggle to defeat. */
  | "brandManaged"
  /** ③ Results — committed, each row showing its own review link. */
  | "results"
  /** ③ Results — a Boosted batch whose rows the posting partner answered
   *  differently: scheduled, sent, held, refused, not sent (B8, spec §2.7). */
  | "boostedResults";

interface World {
  readonly label: string;
  readonly files: number;
  readonly brandOwned: boolean;
  readonly run?: boolean;
  /** Switch the approval hold ON before running (it defaults OFF since
   *  owner 2026-10-22), so the results show the held rows and their links. */
  readonly hold?: boolean;
  /** Per file (by position), the POST /api/posts answer beside `id`. */
  readonly answers?: ReadonlyArray<{ status: number; body: Record<string, unknown> }>;
}

const WORLDS: Record<BatchPostHarnessWorld, World> = {
  schedule: {
    label: "② Schedule — approval OFF by default, one UGC Deal per video",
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
    hold: true,
  },
  boostedResults: {
    label: "③ Results — Boosted: each row says what the posting partner did",
    files: 5,
    brandOwned: false,
    run: true,
    hold: true,
    answers: [
      { status: 201, body: {} },
      { status: 201, body: { held: false, swello: "RECEIPT_PENDING" } },
      { status: 201, body: { held: true, swello: "RECEIPT_PENDING" } },
      { status: 201, body: { held: false, swello: "REFUSED", scheduleWarning: "Saved in Ripple, but the posting partner refused this time: it is outside their 8 AM to 2 AM Eastern posting window. Pick a new time." } },
      { status: 201, body: { held: false, swello: "BLOCKED", scheduleWarning: "Your post was saved, but it is not confirmed with the posting partner yet. Boosted posts need at least 3 hours' notice. Pick a later time." } },
    ],
  },
};

function installStubFetch(world: World) {
  let created = 0;
  const real = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(
      typeof input === "string" ? input : ((input as Request).url ?? input),
    );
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
      const answer = world.answers?.[created++ % world.answers.length] ?? { status: 201, body: {} };
      return new Response(JSON.stringify({ id: `post-${body.videoId ?? "x"}`, ...answer.body }), { status: answer.status });
    }
    return real(input, init);
  }) as typeof fetch;
}

/** Poll for a node rather than guessing a frame count — see BatchPlanHarness. */
function whenPresent(selector: string, then: (el: HTMLElement) => void, text?: RegExp): void {
  let tries = 0;
  const tick = () => {
    const el = text
      ? [...document.querySelectorAll<HTMLElement>(selector)].find((node) => text.test(node.textContent ?? ""))
      : document.querySelector<HTMLElement>(selector);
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

    // The source screen's Continue carries no data attribute; find it by name.
    whenPresent("button", (btn) => {
      btn.click();
      // Pick the batch's deal for real: with two deals the panel starts with
      // none chosen (and therefore no accounts), which is a legitimate state
      // but not the one under review.
      // The deal picker is the app's Radix dropdown (owner 2026-10-29), not a
      // native <select>: open the trigger, then click the option. A synthetic
      // click() has no pointer type, which Radix opens and selects on.
      whenPresent('[aria-label="UGC Deal"]', (trigger) => {
        trigger.click();
        // Match the option by the deal's testid, not its text: the option is a
        // DealOptionRow whose initial tile ("G") prefixes the name in textContent.
        whenPresent('[role="option"]:has([data-testid="deal-option-c1"])', (option) => {
          option.click();
          const run = () => {
            if (world.run) whenPresent("[data-batch-post-run]", (b) => b.click());
          };
          if (world.hold) {
            whenPresent('[data-testid="batch-post-require-approval-toggle"]', (t) => {
              t.click();
              run();
            });
          } else {
            run();
          }
        });
      });
    }, /^Continue$/);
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
      installStubFetch(w);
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
              fulfilment: "BOOSTED",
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
