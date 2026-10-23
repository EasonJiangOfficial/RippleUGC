"use client";

/**
 * components/editor/useEditorOnboardingRoadmap.ts — the client half of the
 * editor onboarding roadmap.
 *
 * Modeled on `components/discord/useAutoEditGate.ts` (same four-value status
 * enum: idle/loading/ready/error) rather than the simpler
 * `useCreatorOnboardingRoadmap` — `app/editor/layout.tsx` needs to distinguish
 * "still checking" from "confirmed" to avoid bouncing on an unknown result
 * (see that file's docblock on the blank/bounce bug), and `useAutoEditGate`'s
 * shape already does that.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { EditorOnboardingRoadmap } from "@/lib/editor/onboarding-roadmap-shared";
import { useOnboardingDisplayChanged } from "@/lib/onboarding/display-sync";

export type EditorOnboardingRoadmapStatus = "idle" | "loading" | "ready" | "error";

export interface UseEditorOnboardingRoadmapResult {
  readonly status: EditorOnboardingRoadmapStatus;
  readonly roadmap: EditorOnboardingRoadmap | null;
  readonly refresh: () => void;
}

export const EDITOR_ONBOARDING_ENDPOINT = "/api/editor/onboarding";

/**
 * Shape check — a proxy/HTML error page must not render as a roadmap, and
 * NEITHER MAY THE FOUR-STEP BRIEF.
 *
 * ⚠️ `{complete, steps}` ALONE IS NOT ENOUGH, AND THAT WAS A REAL BUG. Until
 * 2026-08-27 this checked exactly those two fields, and
 * `/api/editor/onboarding` answered with the read-and-confirm brief
 * (`app/editor/onboarding/steps.ts`), which SATISFIES both. So the hook
 * reported `status: "ready"` with `roadmap.discord === undefined`, and
 * `app/editor/layout.tsx`'s workspace lock gated on "did the editor press a
 * button" instead of Discord / PayPal / tax — silently, with no error anywhere.
 *
 * The three fields added below are ones only `buildEditorOnboardingRoadmap`
 * emits, so the NEXT shape drift fails loudly (status "error" → the layout
 * fails open) rather than passing as a different object. Do not relax this back
 * to a two-field check.
 *
 * ⚠️ `acknowledged` IS PINNED HERE TOO, and it is the one field the BUILDER
 * does not emit — `GET /api/editor/onboarding` hangs it on afterwards. It is
 * the second half of the workspace lock (`editorWorkspaceOnboarded`), so a
 * route that quietly stopped sending it would put the lock straight back to
 * reading only "did the steps get done" — which is QA editing-assignment-09,
 * the bug of letting an unacknowledged editor into a workspace that 403s them
 * everywhere. Requiring it here makes that regression an "error" (fail open,
 * loudly) instead of a silent half-lock.
 */
function isRoadmapPayload(value: unknown): value is EditorOnboardingRoadmap {
  const v = value as Partial<EditorOnboardingRoadmap> | null;
  return (
    !!v &&
    typeof v === "object" &&
    typeof v.complete === "boolean" &&
    Array.isArray(v.steps) &&
    typeof v.pct === "number" &&
    Array.isArray(v.trail) &&
    typeof v.discord === "object" &&
    v.discord !== null &&
    typeof v.acknowledged === "boolean"
  );
}

export function useEditorOnboardingRoadmap(
  options?: { enabled?: boolean },
): UseEditorOnboardingRoadmapResult {
  const enabled = options?.enabled !== false;
  const [status, setStatus] = useState<EditorOnboardingRoadmapStatus>("idle");
  const [roadmap, setRoadmap] = useState<EditorOnboardingRoadmap | null>(null);
  const [nonce, setNonce] = useState(0);
  // Guards a late response from a superseded request overwriting a newer one,
  // and a setState after unmount.
  const runId = useRef(0);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (!enabled) {
      setStatus("idle");
      return;
    }
    const id = ++runId.current;
    let cancelled = false;
    setStatus("loading");

    fetch(EDITOR_ONBOARDING_ENDPOINT, { headers: { Accept: "application/json" } })
      .then(async (res) => {
        // 401/403 included on purpose: a signed-out or non-editor client has
        // no roadmap answer, and pretending otherwise would be a lie.
        if (!res.ok) return null;
        try {
          return (await res.json()) as unknown;
        } catch {
          return null;
        }
      })
      .then((body) => {
        if (cancelled || id !== runId.current) return;
        if (isRoadmapPayload(body)) {
          setRoadmap(body);
          setStatus("ready");
        } else {
          setRoadmap(null);
          setStatus("error");
        }
      })
      .catch(() => {
        if (cancelled || id !== runId.current) return;
        setRoadmap(null);
        setStatus("error");
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, nonce]);

  // "Put onboarding away" / "Bring it back" happen in a different subtree and
  // navigate CLIENT-side, so nothing here would otherwise re-run and the nav
  // row would survive until a hard reload. Re-FETCH, never a pushed value —
  // see lib/onboarding/display-sync.ts.
  useOnboardingDisplayChanged(refresh);

  return { status, roadmap, refresh };
}
