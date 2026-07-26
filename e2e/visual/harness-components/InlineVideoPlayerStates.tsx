"use client";

/**
 * Visual harness for the REAL `components/inspiration/InlineVideoPlayer.tsx`
 * — imported, not copied, so this can never drift from the shipped component.
 *
 * The only thing standing between the real component and a screenshot is that
 * it drives itself off `fetch("...?probe=1")`. So this wrapper installs a
 * deterministic stub `fetch` that answers off the video id, letting all four
 * terminal/loading shells render side by side. The stub is installed DURING
 * RENDER (not in an effect) because React runs a parent's render body before
 * any child's effect — which is exactly when `InlineVideoPlayer` fires its
 * first probe.
 *
 * The `playing` shell is deliberately NOT covered here: it is a bare `<video>`
 * whose markup this change did not touch, and local Chromium ships no H.264
 * decoder, so a fixture would have to be a synthetic `.webm` that proves
 * nothing about the states that actually changed.
 */
import { useState } from "react";
import { InlineVideoPlayer } from "@/components/inspiration/InlineVideoPlayer";

export interface HarnessPlayerCase {
  readonly id: string;
  readonly label: string;
  readonly platform: string;
  readonly postUrl?: string;
  /** What the stubbed probe answers for this id. */
  readonly probe: { state: string; reason?: string };
}

function installStubFetch(cases: readonly HarnessPlayerCase[]) {
  const byId = new Map(cases.map((c) => [c.id, c.probe]));
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    const match = /\/api\/inspiration\/video\/([^/]+)\/play/.exec(url);
    const body = (match && byId.get(decodeURIComponent(match[1]))) ?? {
      state: "unavailable",
      reason: "probe-request-failed",
    };
    return {
      ok: true,
      status: 200,
      json: async () => body,
    } as unknown as Response;
  }) as typeof fetch;
}

export function InlineVideoPlayerStates({ cases }: { cases: readonly HarnessPlayerCase[] }) {
  // useState's initializer runs exactly once, during the first render of this
  // parent — before any InlineVideoPlayer child mounts or probes.
  useState(() => {
    if (typeof window !== "undefined") installStubFetch(cases);
    return null;
  });

  return (
    <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
      {cases.map((c) => (
        <div key={c.id} className="space-y-2">
          <div className="text-xs font-medium text-themed">{c.label}</div>
          {/* Container copied verbatim from VideoPreviewSlideout.tsx's real
              wrapper, so wrapping/truncation here matches the real slide-out:
              a 9:16 black box. The lg:w-[280px] column width is reproduced by
              the 4-up grid at 1440px. */}
          <div className="rounded-xl overflow-hidden bg-black aspect-[9/16] max-h-[70vh]">
            <InlineVideoPlayer
              id={c.id}
              source="TREND_VIDEO"
              posterUrl={null}
              platform={c.platform}
              postUrl={c.postUrl}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
