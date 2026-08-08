"use client";

/**
 * components/editor/EditorMarketplaceView.tsx — the TRANSPORT half of the
 * editor marketplace. `EditorMarketplaceBoard` owns the pixels; this owns the
 * network, and nothing else.
 *
 * The split is not decoration. It is what lets the visual harness render the
 * REAL board (and the REAL container, over a stubbed `fetch`) instead of a copy
 * that drifts, and it keeps every rendering decision testable without a network.
 *
 * ═══ THE DELIVERY UPLOAD IS THREE HOPS, IN THIS ORDER ══════════════════════
 *   1. POST /api/editor/requests/[id]/upload-url → a presigned PUT whose KEY IS
 *      SERVER-DERIVED (`edit-deliveries/{requestId}/…`) and whose length and
 *      content type are INSIDE the signature.
 *   2. PUT the bytes straight to storage. They never transit our server.
 *   3. POST /api/editor/requests/[id]/deliver with the server-issued key.
 *
 * The client never chooses the key. That matters because the delivered path
 * later becomes `Video.storagePath` on a row owned by the CREATOR — see
 * `isOwnedEditDeliveryPath` in lib/editor/requests.ts for the full argument.
 * If the PUT fails, step 3 never runs, so a failed upload can never mark a job
 * delivered.
 *
 * ═══ THE DOWNLOAD IS ONE HOP, AND IT IS DELIBERATELY LAZY ══════════════════
 * `GET /api/editor/requests/[id]/assets` returns every ingredient with a
 * five-minute presigned GET each. It is called when the editor presses "Get
 * files" on a CLAIMED row — never with the queue — because a presigned URL is a
 * bearer token and pre-minting dozens of them per page load hands out live
 * capabilities nobody asked for. See lib/editor/asset-access.ts.
 */
import { useCallback, useEffect, useState } from "react";
import {
  EditorMarketplaceBoard,
  type ActionResult,
  type EditorAssetBundleDto,
  type EditorMarketplaceQueueDto,
} from "@/components/editor/EditorMarketplaceBoard";

export function EditorMarketplaceView() {
  const [queue, setQueue] = useState<EditorMarketplaceQueueDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/editor/requests", { cache: "no-store" });
      if (!res.ok) {
        setLoadError("Could not load the marketplace. Try again in a moment.");
        return;
      }
      setQueue((await res.json()) as EditorMarketplaceQueueDto);
      setLoadError(null);
    } catch {
      setLoadError("Could not load the marketplace. Try again in a moment.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onClaim = useCallback(async (id: string): Promise<ActionResult> => {
    try {
      const res = await fetch(`/api/editor/requests/${id}/claim`, {
        method: "POST",
      });
      const data = (await res.json().catch(() => null)) as {
        error?: string;
        reason?: string;
        activeClaims?: number;
        maxActiveClaims?: number;
      } | null;
      if (res.ok) {
        return {
          ok: true,
          status: res.status,
          activeClaims: data?.activeClaims,
        };
      }
      // The status AND the server's machine-readable `reason` are carried
      // through UNCHANGED so the board can tell three different outcomes apart:
      // the RACE (409 — normal), the CAP (429 — normal, but a different normal),
      // and a genuine failure. Collapsing any of them to a bare message is what
      // makes a working marketplace look broken.
      return {
        ok: false,
        status: res.status,
        error: data?.error,
        reason: data?.reason,
        activeClaims: data?.activeClaims,
        maxActiveClaims: data?.maxActiveClaims,
      };
    } catch {
      return { ok: false, error: "Network error — please try again." };
    }
  }, []);

  const onDeliver = useCallback(
    async (id: string, file: File, note: string | null): Promise<ActionResult> => {
      try {
        // ── 1. A server-derived, length-bound upload target. ────────────────
        const presign = await fetch(`/api/editor/requests/${id}/upload-url`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filename: file.name,
            contentType: file.type || "video/mp4",
            sizeBytes: file.size,
          }),
        });
        if (!presign.ok) {
          const data = (await presign.json().catch(() => null)) as
            | { error?: string }
            | null;
          return {
            ok: false,
            status: presign.status,
            error: data?.error ?? "Could not prepare the upload.",
          };
        }
        const target = (await presign.json()) as {
          uploadUrl: string;
          storagePath: string;
          contentType: string;
        };

        // ── 2. The bytes go straight to storage. ────────────────────────────
        const put = await fetch(target.uploadUrl, {
          method: "PUT",
          headers: { "Content-Type": target.contentType },
          body: file,
        });
        if (!put.ok) {
          return {
            ok: false,
            status: put.status,
            error: "The upload did not complete. Try again.",
          };
        }

        // ── 3. Only now is the job marked delivered. ────────────────────────
        const deliver = await fetch(`/api/editor/requests/${id}/deliver`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ assetPath: target.storagePath, note }),
        });
        if (deliver.ok) return { ok: true, status: deliver.status };
        const data = (await deliver.json().catch(() => null)) as
          | { error?: string }
          | null;
        return {
          ok: false,
          status: deliver.status,
          error: data?.error ?? "Could not deliver this job.",
        };
      } catch {
        return { ok: false, error: "Network error — please try again." };
      }
    },
    [],
  );

  /**
   * Mint download links for one job's ingredients (owner: *"on the editor side
   * when they take the job they should be able to download all the assets"*).
   *
   * ON PRESS, NEVER WITH THE QUEUE. Every URL this returns is a short-lived
   * BEARER TOKEN — minting them for every claimed job on every page load would
   * hand out live capabilities the editor never asked for, and they would be
   * expired by the time they clicked one.
   *
   * `null` on ANY refusal. The route answers 404 for "no such request", "not
   * your claim" and "your claim lapsed" alike — deliberately indistinguishable,
   * so this endpoint cannot be used to probe which request ids exist — so there
   * is nothing here to tell apart, and the board says one thing.
   */
  const onLoadAssets = useCallback(
    async (id: string): Promise<EditorAssetBundleDto | null> => {
      try {
        const res = await fetch(`/api/editor/requests/${id}/assets`, {
          // Never cached: these are expiring capabilities, and a cached bundle
          // is a list of dead links.
          cache: "no-store",
        });
        if (!res.ok) return null;
        return (await res.json()) as EditorAssetBundleDto;
      } catch {
        return null;
      }
    },
    [],
  );

  return (
    <EditorMarketplaceBoard
      queue={queue}
      loading={loading}
      loadError={loadError}
      onClaim={onClaim}
      onDeliver={onDeliver}
      onLoadAssets={onLoadAssets}
      onRefresh={() => void load()}
    />
  );
}
