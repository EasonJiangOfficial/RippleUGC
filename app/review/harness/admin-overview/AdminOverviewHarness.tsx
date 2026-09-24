"use client";

import { useEffect, useState } from "react";
import { AdminNav } from "@/app/admin/components/AdminNav";
import AdminOverviewTab from "@/app/admin/components/AdminOverviewTab";
import type { AdminStats } from "@/app/admin/components/AdminUI";
import { ADMIN_TABS, resolveAdminTab, type AdminTab } from "@/lib/admin/admin-tabs";
import { visibleAdminSections } from "@/lib/admin/admin-navigation";
import { CompactManageFixture, CompactSettingsFixture } from "./CompactAdminFixtures";

const totals = { users: { total: 1284, active7d: 196 }, brands: { total: 42 }, posts: { published: 24810 } } as AdminStats;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export function AdminOverviewHarness({ state, dark, view, restricted }: { state: string; dark: boolean; view: string; restricted: boolean }) {
  const [activeTab, setActiveTab] = useState<AdminTab>(resolveAdminTab(view));
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const previous = document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", dark);
    return () => { document.documentElement.classList.toggle("dark", previous); };
  }, [dark]);
  useEffect(() => {
    const original = window.fetch;
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      if (method.toUpperCase() !== "GET") throw new Error("Read-only visual fixture blocks mutations.");
      const url = input instanceof Request ? input.url : String(input);
      const path = new URL(url, window.location.origin).pathname;
      if (state === "loading") return new Promise<Response>(() => {});
      if (state === "error") return json({ error: "Fixture unavailable" }, 503);
      if (path === "/api/admin/editor-withdrawals") return json({ requests: state === "empty" ? [] : Array.from({ length: 4 }, () => ({ status: "REQUESTED" })) });
      if (path === "/api/admin/partner-calls") return json({ available: true, queue: state === "empty" ? [] : [{}, {}, {}], pending: state === "empty" ? [] : [{}, {}] });
      if (path === "/api/admin/communities" || path === "/api/admin/brands") return json({ communities: [], brands: [] });
      if (path === "/api/admin/brand-billing") return json({ billingContactEmail: "billing@example.com", brandSeatPriceCents: 0 });
      if (path.includes("discord")) return json({ enabled: false, channels: [] });
      throw new Error(`Unexpected fixture read: ${path}`);
    }) as typeof window.fetch;
    setReady(true);
    return () => { window.fetch = original; };
  }, [state]);
  const sections = visibleAdminSections(restricted ? ["stats", "manage", "campaigns"] : ADMIN_TABS, false);
  return <main className={`${dark ? "dark " : ""}min-h-screen bg-[var(--background)] px-4 py-6 text-themed sm:px-8`}>
    <div className="mx-auto max-w-7xl space-y-5">
      <p className="text-micro text-themed-muted">Development fixture · synthetic data only</p>
      <header><h1 className="text-xl font-semibold">Admin</h1><p className="mt-1 text-caption text-themed-muted">People, operations, and finances.</p></header>
      <AdminNav sections={sections} activeTab={activeTab} onSelect={setActiveTab} systemAlertCount={restricted || state !== "ready" ? 0 : 3} systemAlertTone="danger" />
      {ready && (activeTab === "stats" ? <AdminOverviewTab
        stats={state === "error" || state === "loading" ? null : state === "empty" ? { users: { total: 0, active7d: 0 }, brands: { total: 0 }, posts: { published: 0 } } as AdminStats : totals}
        statsError={state === "error"} onRetryStats={() => {}}
        systemAlertCounts={state === "error" || state === "loading" ? null : { info: 0, warn: 0, error: state === "empty" ? 0 : 2, critical: state === "empty" ? 0 : 1, total: state === "empty" ? 0 : 3 }}
        canViewSystemHealth={!restricted} canViewEditors={!restricted} canViewPartnerCalls={!restricted}
        onSelectTab={setActiveTab} renderDetails={() => <p className="text-caption">Detailed statistics are mounted on demand.</p>}
      /> : activeTab === "manage" ? <CompactManageFixture /> : activeTab === "settings" ? <CompactSettingsFixture /> : <section className="rounded-xl border border-themed p-4"><h2>{sections.flatMap((section) => section.tabs).find((tab) => tab.id === activeTab)?.label}</h2><p className="mt-2 text-caption text-themed-muted">Navigation destination preview. No live data or actions.</p></section>)}
    </div>
  </main>;
}
