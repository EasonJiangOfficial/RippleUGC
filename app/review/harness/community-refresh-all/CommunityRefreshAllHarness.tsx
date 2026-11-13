"use client";

import { useEffect, useState } from "react";
import CommunityCreatorsPage from "@/app/community/creators/page";

type State = "idle" | "running" | "done";

const row = (id: string, name: string, views: number, videos: number) => ({
  id,
  creatorId: id,
  name,
  email: null,
  image: null,
  username: name.toLowerCase().replace(/\s+/g, "."),
  totalViews: views,
  videoCount: videos,
  platforms: ["instagram", "tiktok"],
  connectedAccountCount: 3,
  about: { headline: null, bio: null },
  accounts: [],
  portfolioUrl: null,
  publicProfileUrl: null,
  deals: [],
  joinedAt: "2026-10-01T00:00:00.000Z",
  status: null,
  latestEntry: null,
});

const CREATORS = [row("h1", "Eason Jiang", 12_200_000, 585), row("h2", "Maya Chen", 48_200, 31), row("h3", "Thedeantwinzz", 9_400, 12)];

/** Installs the fixture API before the page's first fetch. */
function installFixtureApi(state: State) {
  const real = window.fetch.bind(window);
  let first = true;
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url.startsWith("/api/community/creators")) return json({ creators: CREATORS });
    if (/\/api\/org\/members\/[^/]+\/refresh/.test(url) && init?.method === "POST") {
      // Running: the first creator finishes, the rest never answer.
      if (state === "running" && !first) return new Promise<Response>(() => {});
      first = false;
      return json({ synced: 14, accounts: 4, refreshedAt: new Date().toISOString(), remainingToday: 4, matched: true });
    }
    if (url.startsWith("/api/org/member-statuses")) return json({ statuses: [] });
    if (url.startsWith("/api/org/tracker-phases")) return json({ phases: [] });
    if (url.startsWith("/api/")) return json({});
    return real(input, init);
  };
}

export function CommunityRefreshAllHarness({ state }: { state: State }) {
  const [ready] = useState(() => {
    if (typeof window !== "undefined") installFixtureApi(state);
    return true;
  });
  useEffect(() => {
    if (state === "idle") return;
    const t = setInterval(() => {
      const b = document.querySelector<HTMLButtonElement>('[data-testid="refresh-all-creators"]');
      if (b && !b.disabled) {
        b.click();
        clearInterval(t);
      }
    }, 200);
    return () => clearInterval(t);
  }, [state]);
  return ready ? (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <CommunityCreatorsPage />
    </div>
  ) : null;
}
