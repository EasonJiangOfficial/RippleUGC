"use client";
/**
 * Admin → Boosted accounts: the deal picker grouped by creator (owner
 * 2026-10-12: "make this grouped by creator becuase this is kinda messy").
 * A spread like the owner's screenshot: 14 deals, 7 creators, one with 8.
 * Real AdminBoostedAccountsTab, stubbed fetch, no database.
 */
import { useState } from "react";
import { ToastProvider } from "@/lib/toast-context";
import AdminBoostedAccountsTab from "@/app/admin/components/AdminBoostedAccountsTab";

type Extra = Partial<{ boosted: boolean; hasLivePartnerAccount: boolean; archived: boolean; needsAttach: boolean | null; swelloSetup: "needs_creator_link" | "needs_adoption" | null }>;
const row = (id: string, name: string, ownerLabel: string, ownerEmail: string, extra: Extra = {}) => ({
  id, name, ownerLabel, ownerEmail, boosted: true, hasLivePartnerAccount: true, hasAdminBinding: true, needsAttach: false, archived: false, swelloSetup: null, ...extra,
});
const EASON = ["Eason Jiang", "easonjiang.creator.studio@gmail.com"] as const;
// API order: boosted first, not-boosted / needs review after, archived last.
const CAMPAIGNS = [
  row("e1", "Glow serum launch", ...EASON),
  row("e2", "Desk Daily", ...EASON, { needsAttach: true }),
  row("e3", "Sleep gummies", ...EASON),
  row("e4", "Run club spring", ...EASON, { swelloSetup: "needs_creator_link" }),
  row("e5", "Coffee ritual", ...EASON, { needsAttach: null }),
  row("p1", "Skin barrier 30-day", "Priya Shah", "priya@example.test"),
  row("m1", "Marco's kitchen", "marco", "marco.bellini@example.test"),
  row("a1", "Folk festival recap", "Ana Torres", "ana.torres@example.test"),
  row("t1", "Theo trains", "Theo Park", "theo@example.test"),
  row("e6", "Old bundle offer", ...EASON, { boosted: false }),
  row("e7", "Legacy link test", ...EASON, { boosted: false, hasLivePartnerAccount: false }),
  row("r1", "Rae reviews", "Rae", "Rae", { boosted: false }),
  row("g1", "Gannan outdoors", "Gannan Wu", "gannan.wu@example.test"),
  row("e8", "Winter drop 2025", ...EASON, { archived: true }),
];
const DETAIL = (id: string) => ({
  campaignId: id, campaignName: CAMPAIGNS.find(c => c.id === id)?.name ?? id, connectMode: "ADMIN_CONTROLLED", determined: true, unavailable: false,
  connections: [], hasStaleAdminConnections: false, creatorAccounts: [],
});
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

function install() {
  if (typeof window === "undefined" || (window as { __byCreatorStub?: boolean }).__byCreatorStub) return;
  (window as { __byCreatorStub?: boolean }).__byCreatorStub = true;
  window.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(typeof input === "string" ? input : (input as Request).url ?? input), window.location.origin).pathname;
    if (path === "/api/admin/campaigns/boosted") return json({ unavailable: false, campaigns: CAMPAIGNS });
    const detail = path.match(/^\/api\/admin\/campaigns\/([^/]+)\/connected-accounts$/);
    if (detail) return json(DETAIL(decodeURIComponent(detail[1])));
    if (path.endsWith("/swello-mapping")) return json({ available: true, reason: null, creatorUserId: "creator", mapping: null });
    return json({});
  }) as typeof fetch;
}

export function AdminBoostedByCreator() {
  useState(install);
  return <ToastProvider><AdminBoostedAccountsTab /></ToastProvider>;
}
