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
 *
 * ── Why this paints its own row instead of calling toast.warning() ──────────
 * It used to. The message is "Exit the preview to make changes", and the app's
 * toast stack is `fixed top-4 right-4` with `pointer-events-auto` items — the
 * exact pixels the shell's identity banner puts its **Exit preview** button in.
 * So for the toast's whole 4s life the advice sat ON TOP of the control it was
 * pointing at, and swallowed the click.
 *
 * Moving the GLOBAL toast placement to fix one message would put every toast in
 * the app at risk for a defect in one of them, so the fix is local: this notice
 * renders its own bottom-centre row, clear of the banner and of the toast
 * stack, and nothing else in the app changes. Same surface/accent idiom as
 * components/ui/Toast.tsx, same 4s life, same one-per-3s rate limit.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, X } from "lucide-react";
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

/** Matches the toast auto-dismiss, so the two read as one system. */
const VISIBLE_MS = 4000;

/** Marker so a double mount (React strict mode) cannot double-wrap `fetch`. */
const PATCH_FLAG = "__readOnlyPreviewPatched";

type PatchedFetch = typeof fetch & { [PATCH_FLAG]?: true };

export function ReadOnlyPreviewNotice() {
  const [visible, setVisible] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [exitError, setExitError] = useState<string | null>(null);
  const exitInFlight = useRef(false);
  const recoveryRequested = useRef(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dismiss = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = null;
    setVisible(false);
    recoveryRequested.current = false;
  }, []);

  const exitPreview = async () => {
    if (exitInFlight.current) return;
    exitInFlight.current = true;
    recoveryRequested.current = true;
    setExiting(true);
    setExitError(null);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    try {
      const response = await fetch("/api/auth/clear-impersonation", { method: "POST" });
      const body = await response.json().catch(() => null);
      if (!response.ok || body?.ok !== true) throw new Error("clear refused");
      // Only refresh identity/UI after confirmed cookie clearing. Never replay
      // the write that raised the notice: it may require a fresh user decision.
      window.location.reload();
    } catch {
      setExitError("Could not exit the preview. Try again.");
    } finally {
      exitInFlight.current = false;
      setExiting(false);
    }
  };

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
            setVisible(true);
            if (hideTimer.current) clearTimeout(hideTimer.current);
            if (!recoveryRequested.current) hideTimer.current = setTimeout(() => setVisible(false), VISIBLE_MS);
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
      if (hideTimer.current) clearTimeout(hideTimer.current);
      // Only unwrap if nobody wrapped us in turn, so we never restore a stale
      // `fetch` over someone else's later patch.
      if (window.fetch === patched) window.fetch = original;
    };
  }, []);

  if (!visible) return null;

  return (
    <div
      // Bottom-centre, and `pointer-events-none` on the rail so even the empty
      // margin either side of the row never eats a click on the page beneath.
      // `bottom-24` below `sm` clears the HelpWidget bubble (`fixed bottom-6
      // right-4`), which a full-width row at bottom-4 sits directly on top of
      // on a 390px screen — the same class of defect this file exists to fix.
      className="pointer-events-none fixed inset-x-0 bottom-24 z-[9999] flex justify-center px-4 sm:bottom-4"
      data-testid="read-only-preview-notice"
    >
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-auto flex w-full max-w-md items-start gap-3 rounded-xl border border-themed border-l-4 border-l-amber-500 bg-[var(--surface)] px-4 py-3 shadow-lg"
      >
        <AlertTriangle
          className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-warning)]"
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1 text-sm text-themed">
          <p>{READ_ONLY_PREVIEW_MESSAGE}</p>
          {exitError && <p role="alert" className="mt-2 text-[var(--color-danger)]">{exitError}</p>}
          <button type="button" onClick={exitPreview} disabled={exiting} className="mt-2 rounded-control border border-themed px-3 py-2 text-sm font-semibold bg-themed-hover disabled:opacity-50">
            {exiting ? "Exiting…" : "Exit preview"}
          </button>
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Dismiss"
          className="shrink-0 rounded-lg p-1 text-themed-muted bg-themed-hover transition-colors hover:text-themed"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
