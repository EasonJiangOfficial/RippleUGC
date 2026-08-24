"use client";

/**
 * The shared client handler for a write refused BECAUSE the viewer is in a
 * read-only preview.
 *
 * ── The bug this fixes ──────────────────────────────────────────────────────
 * An org leader called the view-as feature "super inaccurate". Half of that was
 * the wrong workspace (fixed in #1470). The other half is this: writes are
 * blocked during a preview ON PURPOSE, the wall answers 403 with
 * `code: "read_only_session"` (lib/community/mutation-guard.ts) — and exactly
 * ONE component in the app ever read that code. Everywhere else the leader
 * pressed something, it failed, and nothing said the preview was the reason. A
 * designed refusal that looks like a fault IS the inaccuracy.
 *
 * ── Why this is ONE interceptor and not N call sites ────────────────────────
 * The wall is a single method-first check in `middleware.ts` against every
 * non-GET `/api/*` request while any of the four preview cookies is present. So
 * the set of "places that can receive the code" is not a list of components —
 * it is EVERY client mutation in the app, including routes and components
 * written after this file. Patching the fetch sites would mean touching
 * hundreds of them and would still leave the next one silent. There is one
 * producer, so there is one consumer.
 *
 * Mounted once, inside the ToastProvider, by components/ui/ToastWrapper.tsx —
 * which the shell already renders in both of its branches, so every
 * authenticated surface is covered without editing the shell.
 *
 * ── What it does NOT do ─────────────────────────────────────────────────────
 * It never unblocks a write, never alters a response (it reads a `clone()`),
 * and never touches a non-403. Letting a leader ACT as a member is a separate
 * opt-in with its own audit record and is deliberately out of scope.
 */
import { useEffect } from "react";
import { useToast } from "@/lib/toast-context";
import {
  READ_ONLY_PREVIEW_MESSAGE,
  READ_ONLY_SESSION_CODE,
} from "@/lib/community/mutation-guard";

/**
 * One toast per burst. A single user action can fire several writes (an
 * optimistic save plus its refetch); without this, one click paints a stack of
 * identical rows. 3s is comfortably under the 4s auto-dismiss, so a genuine
 * second attempt still gets its own toast.
 */
const REPEAT_WINDOW_MS = 3000;

/** Marker so a double mount (React strict mode) cannot double-wrap `fetch`. */
const PATCH_FLAG = "__readOnlyPreviewPatched";

type PatchedFetch = typeof fetch & { [PATCH_FLAG]?: true };

export function ReadOnlyPreviewNotice() {
  const toast = useToast();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const original = window.fetch as PatchedFetch;
    if (original[PATCH_FLAG]) return;

    let lastShownAt = 0;

    const patched: PatchedFetch = async (...args) => {
      const res = await original(...args);
      // Cheap reject first: only a 403 can be the wall, and reading the body of
      // anything else would be pure overhead on every request in the app.
      if (res.status !== 403) return res;
      try {
        const body = (await res.clone().json()) as { code?: unknown } | null;
        if (body?.code === READ_ONLY_SESSION_CODE) {
          const now = Date.now();
          if (now - lastShownAt > REPEAT_WINDOW_MS) {
            lastShownAt = now;
            toast.warning(READ_ONLY_PREVIEW_MESSAGE);
          }
        }
      } catch {
        // Not JSON, or the body was already consumed upstream. A 403 we cannot
        // read is not our 403 — leave it entirely to the caller.
      }
      return res;
    };
    patched[PATCH_FLAG] = true;
    window.fetch = patched;

    return () => {
      // Only unwrap if nobody wrapped us in turn, so we never restore a stale
      // `fetch` over someone else's later patch.
      if (window.fetch === patched) window.fetch = original;
    };
  }, [toast]);

  return null;
}
