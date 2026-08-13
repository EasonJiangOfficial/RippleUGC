"use client";

/**
 * Visual harness for leader roadmap check-off (#leader-roadmap-checkoff,
 * 2026-08-15) — mounts the REAL `CreatorMemberOpsCard` (leader creator-detail
 * hub, Roadmap tab) and the REAL `MemberRoadmapView` (the member's own
 * roadmap page) with a stub `fetch` answering from
 * e2e/visual/fixtures/leader-roadmap-checkoff.ts. `?view=leader|member`.
 *
 * The leader's "Mark done" click is driven for REAL (not just fixtured as
 * already-done) — clicking POSTs to the stub, which flips the completedAt
 * on THAT step's next GET so the after-state is genuinely produced by the
 * interaction, not a second hand-fed fixture.
 */
import { useState } from "react";
import { CreatorMemberOpsCard } from "@/components/community/CreatorMemberOpsCard";
import { MemberRoadmapView } from "@/components/community/MemberRoadmapView";
import {
  LEADER_ROADMAP_PROGRESS,
  MEMBER_ROADMAP_VIEW,
  MEMBER_OPS_SETTINGS,
} from "@/e2e/visual/fixtures/leader-roadmap-checkoff";

function jsonResponse(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 409, json: async () => body } as unknown as Response;
}

/** Mutable so a driven "Mark done" click can flip s1 for the NEXT GET. */
let s1Completed = false;

function installStubFetch() {
  const real = window.fetch;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : (input as Request).url ?? input);
    const method = (init?.method ?? "GET").toUpperCase();

    // The leader "Mark done" mutation — POST .../roadmap/steps/s1/check.
    if (method === "POST" && url.includes("/roadmap/steps/s1/check")) {
      s1Completed = true;
      return jsonResponse({ completed: true });
    }
    // A refused step's "Mark done" is never rendered (client-side gate), but
    // answer it anyway in case a future regression drives it: mirrors the
    // real 409 body.
    if (method === "POST" && url.includes("/roadmap/steps/")) {
      return jsonResponse(
        { error: "The member hasn't finished every linked lesson yet." },
        false,
      );
    }

    if (url.includes("/api/community/settings") || url.includes("/api/brand/settings")) {
      return jsonResponse(MEMBER_OPS_SETTINGS);
    }
    if (url.includes("/creators/") && url.endsWith("/roadmap")) {
      if (s1Completed) {
        const patched = {
          progress: {
            ...LEADER_ROADMAP_PROGRESS.progress,
            done: LEADER_ROADMAP_PROGRESS.progress.done + 1,
            steps: LEADER_ROADMAP_PROGRESS.progress.steps.map((s) =>
              s.id === "s1" ? { ...s, completedAt: "2026-08-15T20:00:00.000Z" } : s,
            ),
          },
        };
        return jsonResponse(patched);
      }
      return jsonResponse(LEADER_ROADMAP_PROGRESS);
    }
    if (url.includes("/api/community/member/roadmap")) {
      return jsonResponse(MEMBER_ROADMAP_VIEW);
    }
    if (method !== "GET") return jsonResponse({});
    return real(input as RequestInfo, init);
  }) as typeof fetch;
}

export function LeaderRoadmapCheckoffHarness({ view }: { view: "leader" | "member" }) {
  useState(() => {
    if (typeof window !== "undefined") {
      s1Completed = false;
      installStubFetch();
    }
    return null;
  });

  if (view === "member") {
    return (
      <div className="mx-auto max-w-2xl p-6">
        <MemberRoadmapView communityId="community-1" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl p-6">
      <CreatorMemberOpsCard
        memberId="m1"
        apiPrefix="/api/community/creators"
        orgLabel="community"
      />
    </div>
  );
}
