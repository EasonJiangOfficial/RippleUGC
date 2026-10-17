"use client";

/**
 * Visual harness for the REAL `PlannerViewerBoard` (VA view) with the same six
 * deals as the creator harness, Personal Brand collapsed under Editing. Fetch
 * and the persisted layout are installed during render, before mount effects.
 */
import { useState } from "react";
import { PlannerViewerBoard } from "@/components/posts/PlannerViewerBoard";
import {
  DEAL_GROUP_CAMPAIGNS,
  DEAL_GROUP_POSTS,
} from "@/e2e/visual/fixtures/planner-deal-groups";

const PAYLOAD = {
  campaigns: DEAL_GROUP_CAMPAIGNS,
  posts: DEAL_GROUP_POSTS.map((p) => ({
    ...p,
    creativePhase: p.creativePhase === "NOT_STARTED" ? "EDITING" : "FEEDBACK",
    script: null,
  })),
};

function install() {
  try {
    window.localStorage.setItem(
      "planner-viewer-collapsed-v1:anon",
      JSON.stringify(["brand:EDITING:c-personal"]),
    );
    window.localStorage.removeItem("planner-deal-order-v1:anon");
  } catch {
    /* storage blocked: defaults */
  }
  window.fetch = (async () =>
    ({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => PAYLOAD,
      text: async () => JSON.stringify(PAYLOAD),
    }) as unknown as Response) as typeof fetch;
}

export function PlannerViewerDealGroups() {
  useState(() => {
    if (typeof window !== "undefined") install();
    return null;
  });
  return <PlannerViewerBoard dataEndpoint="/api/va/harness/planner" viewerRole="VA" />;
}
