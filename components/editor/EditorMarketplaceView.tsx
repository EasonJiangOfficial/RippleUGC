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
 *   2. PUT the bytes straight to storage. They never transit our server. The
 *      PUT runs through `xhrPut` (lib/upload/multipart-upload.ts) rather than
 *      `fetch`, which cannot report request-body progress in any shipping
 *      browser — same hop, same URL, now observable and cancellable.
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
  type DeliverOptions,
  type EditorAssetBundleDto,
  type EditorMarketplaceQueueDto,
  type EditorRequestPerformanceDto,
} from "@/components/editor/EditorMarketplaceBoard";
import { isUploadCancelled, xhrPut } from "@/lib/upload/multipart-upload";
import { useEditorT } from "@/lib/i18n/useEditorLocale";

/**
 * ═══ ONE FETCH, TWO PAGES ══════════════════════════════════════════════════
 * Owner picked "que shows both of them", so the CLAIMED marketplace rows moved
 * to /editor/queue while the pool stayed on /editor/marketplace. Both surfaces
 * need the SAME payload, and this is the hook that gives it to them.
 *
 * ⚠️ THAT IS NOT A TIDINESS POINT — IT IS THE FIX FOR WHAT THE OWNER REPORTED.
 * Two pages issuing two independent reads of the same endpoint can show two
 * different numbers for one fact, which is precisely the "queue says 0,
 * marketplace says 2 of 6" confusion. `capacity` (the server's count, which the
 * claim gate enforces against) and `claimed` (the scope-filtered, page-capped
 * bucket) come out of ONE response here, so wherever each is rendered they
 * describe the same instant.
 *
 * ⚠️ `capacity.activeClaims` IS STILL NOT `claimed.length`, AND MUST NOT BE
 * MADE SO. The bucket is scope-filtered and capped; the cap counts every
 * CLAIMED row with this editor's id on it, in scope or out (see
 * lib/editor/request-queue.ts). Deriving the strip from the list would make the
 * client MORE PERMISSIVE than the server — a bug this repo has already shipped
 * once. One source, two honestly different numbers.
 */
export function useEditorRequests() {
  // The transport speaks to the editor too: every failure below is a sentence
  // they read. `useEditorT` is memoised on the locale, so the callbacks that
  // list it as a dependency are as stable as they were before.
  const t = useEditorT("marketplace");
  const [queue, setQueue] = useState<EditorMarketplaceQueueDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/editor/requests", { cache: "no-store" });
      if (!res.ok) {
        setLoadError(t("view.loadFailed"));
        return;
      }
      setQueue((await res.json()) as EditorMarketplaceQueueDto);
      setLoadError(null);
    } catch {
      setLoadError(t("view.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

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
        message?: string;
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
        error: data?.error ?? data?.message,
        reason: data?.reason,
        activeClaims: data?.activeClaims,
        maxActiveClaims: data?.maxActiveClaims,
      };
    } catch {
      return { ok: false, error: t("view.networkError") };
    }
  }, [t]);

  const onDeliver = useCallback(
    async (
      id: string,
      files: Array<File | null>,
      note: string | null,
      options?: DeliverOptions,
    ): Promise<ActionResult> => {
      try {
        const paths: string[] = [];
        for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        if (!file) {
          const previous = options?.priorPaths?.[index];
          if (!previous) return { ok: false, error: "Choose every finished video before delivery." };
          paths.push(previous);
          continue;
        }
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
            error: data?.error ?? t("view.presignFailed"),
          };
        }
        const target = (await presign.json()) as {
          uploadUrl: string;
          storagePath: string;
          contentType: string;
        };

        // ── 2. The bytes go straight to storage. ────────────────────────────
        //
        // ⚠️ `xhrPut` (lib/upload/multipart-upload.ts), NOT `fetch`. This is the
        // SAME hop to the SAME presigned URL — the change is that `fetch` still
        // cannot report request-body progress in any shipping browser, so a
        // multi-GB delivery gave the editor no way to tell a stalled upload
        // from a slow one and no way out of a mistake short of reloading. That
        // primitive already exists here for exactly this reason; a second one
        // is not written.
        //
        // `Content-Length` is deliberately never set by hand — the browser sets
        // it from the blob, which is the value the presigned URL's signature
        // binds.
        try {
          await xhrPut({
            url: target.uploadUrl,
            body: file,
            contentType: target.contentType,
            onProgress: (loaded) =>
              options?.onProgress?.(Math.round(((index + (file.size > 0 ? loaded / file.size : 0)) / files.length) * 100)),
            signal: options?.signal,
          });
        } catch (err) {
          // ⚠️ EITHER WAY, STEP 3 NEVER RUNS — which is the property the
          // three-hop order was chosen for: a failed or cancelled upload can
          // never mark a job delivered.
          //
          // The editor pressing cancel is a NORMAL outcome, not a failure, so
          // it is reported as a machine-readable reason (never as prose the
          // board would have to parse) and the board renders it neutrally.
          if (isUploadCancelled(err)) return { ok: false, reason: "CANCELLED" };
          return { ok: false, error: t("view.uploadFailed") };
        }

        paths.push(target.storagePath);
        }
        // ── 3. Only after all uploads is the job marked delivered. ─────────
        const deliver = await fetch(`/api/editor/requests/${id}/deliver`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ assetPaths: paths, note }),
        });
        if (deliver.ok) return { ok: true, status: deliver.status };
        const data = (await deliver.json().catch(() => null)) as
          | { error?: string }
          | null;
        return {
          ok: false,
          status: deliver.status,
          error: data?.error ?? t("deliver.failed"),
        };
      } catch {
        return { ok: false, error: t("view.networkError") };
      }
    },
    [t],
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

  /**
   * Q17 — "can the editor see how the delivered cut did?" ONE HOP, ON PRESS,
   * NEVER WITH THE QUEUE — same discipline as `onLoadAssets` above: this
   * reads `PostViewSnapshot`/`PlatformPost` rows on request rather than
   * pre-computing performance for every delivered row on every page load.
   * `null` on ANY refusal (network error, 404) — the caller renders one
   * "couldn't load" message rather than trying to tell those apart.
   */
  const onLoadPerformance = useCallback(
    async (id: string): Promise<EditorRequestPerformanceDto | null> => {
      try {
        const res = await fetch(`/api/editor/requests/${id}/performance`, {
          cache: "no-store",
        });
        if (!res.ok) return null;
        return (await res.json()) as EditorRequestPerformanceDto;
      } catch {
        return null;
      }
    },
    [],
  );

  return {
    queue,
    loading,
    loadError,
    onClaim,
    onDeliver,
    onLoadAssets,
    onLoadPerformance,
    refresh: useCallback(() => void load(), [load]),
  };
}

/** /editor/marketplace — the OPEN POOL. Claimed jobs live on /editor/queue. */
export function EditorMarketplaceView() {
  const { queue, loading, loadError, onClaim, onDeliver, onLoadAssets, refresh } =
    useEditorRequests();

  return (
    <EditorMarketplaceBoard
      queue={queue}
      loading={loading}
      loadError={loadError}
      onClaim={onClaim}
      onDeliver={onDeliver}
      onLoadAssets={onLoadAssets}
      onRefresh={refresh}
    />
  );
}
