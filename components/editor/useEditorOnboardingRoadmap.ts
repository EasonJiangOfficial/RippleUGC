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

export type EditorOnboardingRoadmapStatus = "idle" | "loading" | "ready" | "error";

export interface UseEditorOnboardingRoadmapResult {
  readonly status: EditorOnboardingRoadmapStatus;
  readonly roadmap: EditorOnboardingRoadmap | null;
  readonly refresh: () => void;
}

export const EDITOR_ONBOARDING_ENDPOINT = "/api/editor/onboarding";

/** Minimal shape check — a proxy/HTML error page must not render as a roadmap. */
function isRoadmapPayload(value: unknown): value is EditorOnboardingRoadmap {
  const v = value as Partial<EditorOnboardingRoadmap> | null;
  return (
    !!v &&
    typeof v === "object" &&
    typeof v.complete === "boolean" &&
    Array.isArray(v.steps)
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

  return { status, roadmap, refresh };
}
