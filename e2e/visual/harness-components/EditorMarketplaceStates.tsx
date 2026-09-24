"use client";

/**
 * Visual harness for the EDITOR marketplace (owner spec Q12.2 / Q12.4 / Q14).
 *
 * ═══ THE REAL COMPONENTS, NEVER A COPY ═════════════════════════════════════
 * Two fidelity tiers are used deliberately, and the choice is per-case:
 *
 *   - Most cases render the REAL `EditorMarketplaceBoard` on fixtures. It owns
 *     no transport, so there is nothing to stub and nothing that can drift.
 *   - The `live` case renders the REAL `EditorMarketplaceView` — the container —
 *     over a STUBBED `window.fetch`. That exercises the whole shipped path
 *     (mount → GET /api/editor/requests → render → POST claim → refetch), which
 *     is the only way a screenshot can be evidence that the page is WIRED and
 *     not merely that a fixture renders.
 *
 * The clock is INJECTED (`now={NOW}`) so every "19h left to claim" is
 * byte-stable across captures. Without it, each run would produce a diff for
 * reasons that have nothing to do with the code.
 *
 * The fetch stub is installed in a `useState` initialiser rather than an effect
 * so it is in place BEFORE the container's mount effect fires — an effect-based
 * stub loses that race and the first GET escapes to the real (nonexistent) API.
 */
import { useState } from "react";
import {
  EditorClaimedJobsPanel,
  EditorDeliveredJobsPanel,
  EditorMarketplaceBoard,
  type ActionResult,
  type DeliverOptions,
  type EditorMarketplaceQueueDto,
} from "@/components/editor/EditorMarketplaceBoard";
import { EditorMarketplaceView } from "@/components/editor/EditorMarketplaceView";
import {
  AT_CAPACITY_QUEUE,
  CLAIMED_ONLY_QUEUE,
  DELIVERED_ONLY_QUEUE,
  EMPTY_QUEUE,
  INACTIVE_QUEUE,
  LAPSED_ONLY_QUEUE,
  NOW,
  POPULATED_QUEUE,
} from "@/e2e/visual/fixtures/editor-marketplace";

export type EditorMarketplaceCase =
  /** Nothing in the pool — the true first-visit state for a new editor. */
  | "empty"
  /** The pool with work in it, plus every other section at once. */
  | "populated"
  /** One claimed job and the deliver form. */
  | "claimed"
  | "claimed-multi"
  /** A finished job. */
  | "delivered"
  /** Q14's TWO outcomes, side by side and nothing else in frame. */
  | "timeouts"
  /** Q15 — a team seat with no admin grant. */
  | "inactive"
  /**
   * ⚠️ THE 6-JOB CAP. Byte-for-byte the `populated` pool, with the SERVER's
   * capacity at 6/6: every Accept disabled, the strip warn-toned, each row
   * explaining itself. Diffing the two captures isolates the entire cap feature
   * — nothing else on the page moves between them.
   */
  | "capacity"
  /** Failure to load. */
  | "error"
  /** The REAL container over a stubbed fetch — proves the wiring. */
  | "live";

const QUEUES: Record<string, EditorMarketplaceQueueDto> = {
  empty: EMPTY_QUEUE,
  populated: POPULATED_QUEUE,
  claimed: CLAIMED_ONLY_QUEUE,
  "claimed-multi": CLAIMED_ONLY_QUEUE,
  delivered: DELIVERED_ONLY_QUEUE,
  timeouts: LAPSED_ONLY_QUEUE,
  inactive: INACTIVE_QUEUE,
  capacity: AT_CAPACITY_QUEUE,
};

/**
 * The stub. It answers the three endpoints the container calls and NOTHING
 * else — an unknown URL rejects loudly rather than resolving empty, so a
 * capture can never quietly screenshot a page whose request went nowhere.
 *
 * The claim endpoint returns 409 for the second job in the pool, so the
 * harness can capture BOTH branches of the race from the same surface.
 */
function capacityAfterClaim(activeClaims: number) {
  const maxActiveClaims = 6;
  return {
    activeClaims,
    maxActiveClaims,
    atCapacity: activeClaims >= maxActiveClaims,
  };
}

function installFetchStub(): void {
  // The initialiser also runs during SSR, where there is no `window` and no
  // fetch to intercept. Bailing here (rather than in the caller) keeps the
  // "install before the mount effect" ordering intact on the client.
  if (typeof window === "undefined") return;
  let queue: EditorMarketplaceQueueDto = structuredClone(POPULATED_QUEUE);

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();

    if (url.endsWith("/api/editor/requests") && (!init || init.method === undefined)) {
      return json(queue);
    }

    const claim = url.match(/\/api\/editor\/requests\/([^/]+)\/claim$/);
    if (claim) {
      const id = claim[1];
      // r2 is the contested row: somebody else always wins it.
      if (id === "r2") {
        return json({ error: "Another editor already claimed this request." }, 409);
      }
      // The CAP, from the live wiring's point of view. Once the stubbed queue
      // reports no headroom the container must surface the server's 429 (and
      // its `reason`) rather than the 409 race — capturing that from the REAL
      // container is the only way a screenshot proves the two are wired apart.
      if (queue.capacity.atCapacity) {
        return json(
          {
            error: `You're already working on ${queue.capacity.activeClaims} jobs. Deliver one before claiming another: the limit is ${queue.capacity.maxActiveClaims}.`,
            reason: "AT_CAPACITY",
            activeClaims: queue.capacity.activeClaims,
            maxActiveClaims: queue.capacity.maxActiveClaims,
          },
          429,
        );
      }
      const row = queue.available.find((r) => r.id === id);
      if (row) {
        queue = {
          ...queue,
          available: queue.available.filter((r) => r.id !== id),
          claimed: [
            ...queue.claimed,
            {
              ...row,
              status: "CLAIMED",
              mine: true,
              claimedAt: NOW.toISOString(),
              deliveryDeadlineAt: new Date(
                NOW.getTime() + 72 * 60 * 60 * 1000,
              ).toISOString(),
            },
          ],
          // The server's count advances with the claim, exactly as
          // `claimEditRequest` returns it — so the capacity strip in the LIVE
          // capture moves for the same reason it moves in production.
          capacity: capacityAfterClaim(queue.capacity.activeClaims + 1),
        };
      }
      return json({
        ok: true,
        editRequestId: id,
        activeClaims: queue.capacity.activeClaims + 1,
      });
    }

    if (/\/api\/editor\/requests\/[^/]+\/upload-url$/.test(url)) {
      return json({
        uploadUrl: "https://storage.example.invalid/put",
        storagePath: "edit-deliveries/r4/abc/final-cut.mp4",
        contentType: "video/mp4",
      });
    }
    if (url === "https://storage.example.invalid/put") return new Response(null, { status: 200 });

    const deliver = url.match(/\/api\/editor\/requests\/([^/]+)\/deliver$/);
    if (deliver) return json({ ok: true, editRequestId: deliver[1] });

    return Promise.reject(new Error(`[harness] unstubbed fetch: ${url}`));
  }) as typeof window.fetch;
}

export function EditorMarketplaceStates({ kase }: { kase: string }) {
  // Runs BEFORE the container's mount effect — see the docblock.
  useState(() => {
    if (kase === "live") installFetchStub();
    return null;
  });

  if (kase === "live") return <EditorMarketplaceView />;

  // ⚠️ CLAIMED JOBS ARE NOT ON /editor/marketplace ANY MORE. Owner: *"que shows
  // both of them"* — they render on /editor/queue through
  // `EditorClaimedJobsPanel`, beside the assigned Drive pool. The `claimed`
  // case therefore captures THAT component, which is where the card, the
  // slide-out and the delivery upload now live.
  //
  // ⚠️ THREE `claimed` CASES, because the delivery box has four states and
  // three of them are only reachable THROUGH a transport (owner, 2026-08-26:
  // *"the ui should look differnet when a video is finally uploaded"*).
  // `claimed` alone gives empty and, once a file is attached through the real
  // picker, attached. `claimed-uploading` reports real progress and then never
  // settles, so the capture holds mid-flight. `claimed-failed` refuses, so the
  // failure treatment is a screenshot and not a description.
  if (kase.startsWith("claimed")) {
    const onDeliver =
      kase === "claimed-uploading"
        ? async (
            _id: string,
            _files: Array<File | null>,
            _note: string | null,
            options?: DeliverOptions,
          ) => {
            options?.onProgress?.(62);
            // Deliberately never settles — a mid-transfer capture needs the
            // upload to still be in flight when the shutter falls.
            return new Promise<ActionResult>(() => {});
          }
        : kase === "claimed-failed"
          ? async () => ({
              ok: false,
              status: 502,
              error:
                "Upload to storage failed (502). This can be an expired upload link, a storage/CORS problem, or the request being blocked - try again.",
            })
          : async () => ({ ok: true, status: 200 });
    return (
      <EditorClaimedJobsPanel
        rows={kase === "claimed-multi" ? [{ ...CLAIMED_ONLY_QUEUE.claimed[0], videoCount: 3, deliveries: [{ index: 0, assetPath: "edit-deliveries/prior.mp4" }] }] : CLAIMED_ONLY_QUEUE.claimed}
        capacity={CLAIMED_ONLY_QUEUE.capacity}
        now={NOW}
        onDeliver={onDeliver}
        onLoadAssets={kase === "claimed-multi" ? async (id) => ({
          editRequestId: id,
          expiresInSeconds: 300,
          assets: [0, 0, 1, 1, 2].map((outputIndex, index) => ({
            id: `ingredient-${index + 1}`,
            outputIndex,
            kind: "VIDEO",
            filename: `source-${index + 1}.mp4`,
            contentType: "video/mp4",
            sizeBytes: 1024 * (index + 1),
            url: "https://example.com/source.mp4",
            unavailableReason: null,
          })),
        }) : undefined}
        onRefresh={() => {}}
      />
    );
  }

  // ⚠️ DELIVERED ROWS ARE NOT ON /editor/marketplace ANY MORE EITHER. Owner:
  // *"this should be in que if it isnt and also remove it from marketplace"*
  // — same move as `claimed` above, to `EditorDeliveredJobsPanel` on
  // /editor/queue. Q17's performance affordance has nothing to load from a
  // static fixture, so the capture shows the collapsed section and the row;
  // opening it live is covered by the component tests, not a screenshot.
  if (kase === "delivered") {
    return (
      <EditorDeliveredJobsPanel
        rows={DELIVERED_ONLY_QUEUE.delivered}
        now={NOW}
        onRefresh={() => {}}
      />
    );
  }

  if (kase === "error") {
    return (
      <EditorMarketplaceBoard
        queue={null}
        loadError="Could not load the marketplace. Try again in a moment."
        now={NOW}
      />
    );
  }

  const queue = QUEUES[kase] ?? EMPTY_QUEUE;
  return (
    <EditorMarketplaceBoard
      queue={queue}
      now={NOW}
      // Real callbacks so the busy/lost/done states are reachable by driving
      // the REAL controls, not by feeding a different fixture.
      onClaim={async (id) =>
        // Three reachable outcomes from the REAL control, so all three
        // treatments are capturable: the cap (429), the race (409), success.
        queue.capacity.atCapacity
          ? {
              ok: false,
              status: 429,
              reason: "AT_CAPACITY",
              activeClaims: queue.capacity.activeClaims,
              maxActiveClaims: queue.capacity.maxActiveClaims,
            }
          : id === "r2"
            ? { ok: false, status: 409 }
            : { ok: true, status: 200 }
      }
      onDeliver={async () => ({ ok: true, status: 200 })}
      onRefresh={() => {}}
    />
  );
}
