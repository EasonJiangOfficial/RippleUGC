"use client";

/**
 * Visual harness for the REAL `PostPlannerTable` in phase grouping, with six
 * UGC deal groups (one collapsed) — the reorder + collapse surface. Imported,
 * not copied. `fetch` and the persisted layout are installed DURING RENDER
 * (useState's once-only initializer) so the table's mount effects see them.
 * The harness has no session, so the table's storage scope is `anon`.
 */
import { useState } from "react";
import { PostPlannerTable } from "@/components/posts/PostPlannerTable";
import {
  ADD_PER_DEAL_CAMPAIGNS,
  ADD_PER_DEAL_COLLAPSED,
  ADD_PER_DEAL_POSTS,
  DEAL_GROUP_CAMPAIGNS,
  DEAL_GROUP_COLLAPSED,
  DEAL_GROUP_POSTS,
} from "@/e2e/visual/fixtures/planner-deal-groups";

/** `?state=add-per-deal` swaps in the per-deal add-bar board; `&mode=flat`
 *  renders the same rows in the flat date view. */
function install() {
  const params = new URLSearchParams(window.location.search);
  const perDeal = params.get("state") === "add-per-deal";
  const campaigns = perDeal ? ADD_PER_DEAL_CAMPAIGNS : DEAL_GROUP_CAMPAIGNS;
  const posts = perDeal ? ADD_PER_DEAL_POSTS : DEAL_GROUP_POSTS;
  try {
    window.localStorage.setItem(
      "planner:groupMode",
      params.get("mode") === "flat" ? "none" : "phase",
    );
    window.localStorage.setItem("planner:sortMode", "custom");
    window.localStorage.setItem(
      "planner-table-deviations-v2:anon",
      JSON.stringify(perDeal ? ADD_PER_DEAL_COLLAPSED : DEAL_GROUP_COLLAPSED),
    );
    window.localStorage.removeItem("planner-deal-order-v1:anon");
  } catch {
    /* storage blocked: the board renders its defaults */
  }
  window.fetch = (async (input: RequestInfo | URL) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    const json = (body: unknown) =>
      ({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => body,
        text: async () => JSON.stringify(body),
      }) as unknown as Response;
    if (url.includes("/api/campaigns")) return json(campaigns);
    if (url.includes("/api/posts")) return json(posts);
    return json({});
  }) as typeof fetch;
}

export function PlannerDealGroupsBoard() {
  useState(() => {
    if (typeof window !== "undefined") install();
    return null;
  });
  return <PostPlannerTable onRowClick={() => {}} />;
}
