"use client";

/**
 * Client half of the creator-deal-editor harness (see page.tsx): the real
 * CreatorIdentityBlock with `window.fetch` stubbed during the first render.
 * The PATCH answers 200 with the new version, or the 409 when `conflict`.
 * Anything else under /api is a 404, never the network.
 */
import { useState } from "react";
import { CreatorIdentityBlock } from "@/components/org/CreatorIdentityBlock";
import type { CreatorNowFacts } from "@/lib/org/creator-now";
import type { DealTerms } from "@/lib/org/member-deal-edit";

const NOW: CreatorNowFacts = {
  status: null,
  tracker: { light: "GREEN", startDate: null, milestone: "First 10 videos", notes: null, phase: null },
  dayN: 21,
  roadmap: { done: 5, total: 12, overdue: 0 },
  lastCheckIn: null,
  videosLast7d: 6,
  openAlerts: [],
};

const DEALS = [
  { id: "d-spring", name: "Spring Push" },
  { id: "d-acme", name: "Acme Q4 Launch" },
];

const TERMS: DealTerms[] = [
  {
    id: "d-spring",
    name: "Spring Push",
    description: "Hook in the first second, product on screen by 0:03.",
    dailyVideos: 2,
    updatedAt: "2026-10-27T10:00:00.000Z",
  },
];

let installed = false;
function installStubFetch(conflict: boolean) {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const real = window.fetch.bind(window);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, window.location.origin);
    if (!url.pathname.startsWith("/api/")) return real(input as RequestInfo, init);
    if (url.pathname === "/api/org/member-statuses") return json({ statuses: [] });
    if (url.pathname.startsWith("/api/org/members/") && init?.method === "PATCH") {
      await new Promise((r) => setTimeout(r, 250));
      if (conflict) return json({ error: "This UGC deal changed since you opened it." }, 409);
      const body = JSON.parse(String(init.body)) as Partial<DealTerms>;
      return json({ deal: { ...TERMS[0], ...body, updatedAt: new Date().toISOString() } });
    }
    return json({ error: "not stubbed" }, 404);
  }) as typeof window.fetch;
}

export function CreatorDealEditorStates({ conflict }: { conflict: boolean }) {
  installStubFetch(conflict);
  const [terms, setTerms] = useState<DealTerms[]>(TERMS);
  const deals = DEALS.map((d) => ({ ...d, name: terms.find((t) => t.id === d.id)?.name ?? d.name }));
  const block = {
    orgKind: "community" as const,
    creatorId: "creator-1",
    name: "Francis Cedro",
    username: "francis.cedro",
    image: null,
    joinedAt: "2026-10-07T15:00:00.000Z",
    totalViews: 48_200,
    publicProfileUrl: null,
    accounts: [
      { platform: "TIKTOK", username: "francis.cedro", profileUrl: null },
      { platform: "INSTAGRAM", username: "francis.ig", profileUrl: null },
    ],
    deals,
    brands: ["Acme"],
    now: NOW,
  };

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl space-y-6">
        <section className="space-y-2" data-testid="harness-editable">
          <h2 className="text-label text-themed-muted">Coach</h2>
          <CreatorIdentityBlock
            {...block}
            readOnly={false}
            dealTerms={terms}
            onDealSaved={(deal) => setTerms((ts) => ts.map((t) => (t.id === deal.id ? deal : t)))}
          />
        </section>
        <section className="space-y-2" data-testid="harness-readonly">
          <h2 className="text-label text-themed-muted">View-as</h2>
          <CreatorIdentityBlock {...block} readOnly dealTerms={terms} />
        </section>
      </div>
    </div>
  );
}
