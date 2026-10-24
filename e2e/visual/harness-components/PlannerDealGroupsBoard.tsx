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
  REORDER_CAMPAIGNS,
  REORDER_POSTS,
} from "@/e2e/visual/fixtures/planner-deal-groups";

/** `?state=add-per-deal` swaps in the per-deal add-bar board; `?state=reorder`
 *  the owner's one-group board with a session-storage "server" (drops, adds
 *  and reloads persist; `&reset=1` restores it); `&mode=flat` renders the
 *  same rows in the flat date view. */
function install() {
  const params = new URLSearchParams(window.location.search);
  if (params.get("state") === "reorder") return installReorder(params);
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

const REORDER_STORE = "harness-planner-reorder-store";

function installReorder(params: URLSearchParams) {
  type Row = (typeof REORDER_POSTS)[number];
  const load = (): Row[] => {
    try {
      const raw = params.get("reset") ? null : window.sessionStorage.getItem(REORDER_STORE);
      if (raw) return JSON.parse(raw) as Row[];
    } catch {
      /* fall through to the fixture */
    }
    return REORDER_POSTS.map((p) => ({ ...p }));
  };
  let store = load();
  const save = () => {
    try {
      window.sessionStorage.setItem(REORDER_STORE, JSON.stringify(store));
    } catch {
      /* storage blocked: the store lives for this page only */
    }
  };
  save();
  try {
    window.localStorage.setItem("planner:groupMode", params.get("mode") === "flat" ? "none" : "phase");
    window.localStorage.setItem("planner:sortMode", "custom");
    window.localStorage.removeItem("planner-table-deviations-v2:anon");
    window.localStorage.removeItem("planner-table-show-all-v1:anon");
  } catch {
    /* storage blocked */
  }
  let seq = 0;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(typeof input === "string" ? input : ((input as Request).url ?? input));
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const json = (b: unknown, status = 200) =>
      ({
        ok: true,
        status,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => b,
        text: async () => JSON.stringify(b),
      }) as unknown as Response;
    if (url.includes("/api/campaigns")) return json(REORDER_CAMPAIGNS);
    if (url.includes("/api/posts/rebalance-sort-order")) {
      for (const r of body.sortOrders as Array<{ id: string; sortOrder: number }>) {
        const p = store.find((s) => s.id === r.id);
        if (p) p.sortOrder = r.sortOrder;
      }
      save();
      return json({});
    }
    if (url.includes("/api/posts/draft")) {
      seq += 1;
      const created: Row = {
        ...REORDER_POSTS[0],
        id: `new-${Date.now()}-${seq}`,
        description: "",
        video: null as unknown as Row["video"],
        targets: [],
        scheduledAt: body.scheduledAt,
        creativePhase: body.creativePhase ?? "NOT_STARTED",
        campaignId: body.campaignId ?? null,
        sortOrder: 1,
      };
      store.push(created);
      save();
      return json(created, 201);
    }
    const m = url.match(/\/api\/posts\/([^/?]+)$/);
    if (m && method === "PATCH") {
      const p = store.find((s) => s.id === m[1]);
      if (p) Object.assign(p, body);
      save();
      return json(p ?? {});
    }
    if (url.includes("/api/posts")) return json(store);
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
