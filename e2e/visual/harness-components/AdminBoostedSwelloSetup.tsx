"use client";
/**
 * Admin → Boosted accounts: every live Boosted deal that cannot post yet is
 * counted and marked (2026-10-03: five deals were unlinked, nobody could see it).
 * Real AdminBoostedAccountsTab, stubbed fetch, no database.
 */
import { useState } from "react";
import { ToastProvider } from "@/lib/toast-context";
import AdminBoostedAccountsTab from "@/app/admin/components/AdminBoostedAccountsTab";

const row = (id: string, name: string, owner: string, swelloSetup: "needs_creator_link" | "needs_adoption" | null) => ({
  id, name, ownerLabel: owner, ownerEmail: `${owner.toLowerCase()}@example.test`, boosted: true, hasLivePartnerAccount: true, hasAdminBinding: true, needsAttach: false, archived: false, swelloSetup,
});
const CAMPAIGNS = [
  row("c-folk", "Folk", "Gannan", "needs_creator_link"),
  row("c-glow", "Glow serum", "Priya", "needs_creator_link"),
  row("c-desk", "Desk Daily", "Marco", "needs_adoption"),
  row("c-sleep", "Sleep gummies", "Ana", "needs_creator_link"),
  row("c-run", "Run club", "Theo", "needs_creator_link"),
  row("c-ok", "Linked deal", "Rae", null),
];
const DETAIL = (id: string) => ({
  campaignId: id, campaignName: CAMPAIGNS.find(c => c.id === id)?.name ?? id, connectMode: "ADMIN_CONTROLLED", determined: true, unavailable: false,
  connections: [], hasStaleAdminConnections: false,
  creatorAccounts: [
    { id: "acc-tt", platform: "TIKTOK", username: "lockedinwithragz", provider: "PARTNER", disconnectedAt: null, campaignId: id },
    { id: "acc-ig", platform: "INSTAGRAM", username: "lockinwithragz", provider: "PARTNER", disconnectedAt: null, campaignId: id },
  ],
});
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });

function install() {
  if (typeof window === "undefined" || (window as { __swelloSetupStub?: boolean }).__swelloSetupStub) return;
  (window as { __swelloSetupStub?: boolean }).__swelloSetupStub = true;
  window.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(typeof input === "string" ? input : (input as Request).url ?? input), window.location.origin).pathname;
    if (path === "/api/admin/campaigns/boosted") return json({ unavailable: false, campaigns: CAMPAIGNS });
    const detail = path.match(/^\/api\/admin\/campaigns\/([^/]+)\/connected-accounts$/);
    if (detail) return json(DETAIL(decodeURIComponent(detail[1])));
    if (path.endsWith("/swello-mapping")) return json({ available: true, reason: null, creatorUserId: "creator", mapping: null });
    return json({});
  }) as typeof fetch;
}

export function AdminBoostedSwelloSetup() {
  useState(install);
  return <ToastProvider><AdminBoostedAccountsTab /></ToastProvider>;
}
