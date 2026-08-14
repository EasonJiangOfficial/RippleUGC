"use client";

/**
 * Visual harness for /editor/queue (`components/editor/EditorQueueView.tsx`).
 *
 * ═══ WHY THIS HARNESS EXISTS ═══════════════════════════════════════════════
 * The queue rows painted their rugc-code badge and their "Reference video" link
 * with `text-[var(--accent)]`. `--accent` is a SURFACE token (`--accent:
 * var(--surface-hover)`, app/globals.css:29), so both rendered in the
 * hover-background colour — near-invisible in BOTH themes. Worse, the row's
 * PRIMARY button paired a solid `bg-[var(--accent)]` with `text-white`, which
 * is white on `#eaeaed` (~1.2:1) in the light theme — "Claim this edit" was
 * effectively invisible for as long as the page existed.
 *
 * The identical defect was found and fixed in `EditorMarketplaceBoard.tsx` by
 * switching to `--color-primary`, and it was found there BY A VISUAL CAPTURE.
 * /editor/queue had no capture surface at all, which is exactly why the bug
 * survived here; this harness is that missing surface.
 *
 * ═══ THE REAL COMPONENT, NEVER A COPY ══════════════════════════════════════
 * `EditorQueueView` takes NO props — it owns its own transport (`GET
 * /api/editor/queue` on mount). So there is no fixture-only fidelity tier
 * available here: the only way to render it is to stub `window.fetch`. That is
 * strictly better for this purpose, because it means the capture proves the
 * SHIPPED component in its SHIPPED wiring, not a lookalike.
 *
 * The stub is installed in a `useState` initialiser, not an effect: the view's
 * own `useEffect` fires its GET immediately on mount, and an effect-based stub
 * loses that race, letting the first request escape to the real API.
 */
import { useState } from "react";
import { EditorQueueView } from "@/components/editor/EditorQueueView";
import {
  HEADROOM_CAPACITY,
  MY_CLAIMED,
} from "@/e2e/visual/fixtures/editor-marketplace";
import {
  EMPTY_QUEUE,
  POPULATED_QUEUE,
} from "@/e2e/visual/fixtures/editor-queue";

export type EditorQueueCase =
  /** Both sections populated — the contrast review is read from THIS one. */
  | "populated"
  /** Nothing to claim and nothing claimed. */
  | "empty"
  /** The GET fails — the red error banner. */
  | "error";

const QUEUES = {
  populated: POPULATED_QUEUE,
  empty: EMPTY_QUEUE,
} as const;

/**
 * Answers the ONE endpoint the view calls, and nothing else. An unknown URL
 * rejects loudly rather than resolving empty, so a capture can never quietly
 * screenshot a page whose request went nowhere.
 */
function installFetchStub(kase: string): void {
  // Also runs during SSR, where there is no `window` and no fetch to intercept.
  if (typeof window === "undefined") return;

  window.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();

    if (url.startsWith("/api/editor/queue")) {
      if (kase === "error") {
        return new Response("nope", { status: 500 });
      }
      const queue = QUEUES[kase === "empty" ? "empty" : "populated"];
      return new Response(JSON.stringify(queue), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    // ⚠️ THE SECOND ENDPOINT. Owner: *"que shows both of them"* — this page now
    // reads `EditTask` (above) AND `EditRequest` (here), as two separate
    // queries feeding two separate sections. Stubbing only the first would make
    // the harness throw, which is exactly the loud failure this stub is for.
    if (url === "/api/editor/requests") {
      return new Response(
        JSON.stringify({
          available: [],
          // The populated capture must show BOTH sections with rows in them —
          // that pairing IS the screenshot's whole point.
          claimed: kase === "empty" || kase === "error" ? [] : MY_CLAIMED,
          delivered: [],
          lapsed: [],
          scope: { globalScope: true, active: true, actingBrandId: "org_nova" },
          capacity:
            kase === "empty" || kase === "error"
              ? { activeClaims: 0, maxActiveClaims: 6, atCapacity: false }
              : HEADROOM_CAPACITY,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    throw new Error(`[editor-queue harness] unstubbed request: ${url}`);
  }) as typeof window.fetch;
}

export function EditorQueueStates({ kase }: { kase: string }) {
  useState(() => {
    installFetchStub(kase);
    return null;
  });

  return (
    <div className="min-h-screen bg-[var(--background)]">
      <EditorQueueView />
    </div>
  );
}
