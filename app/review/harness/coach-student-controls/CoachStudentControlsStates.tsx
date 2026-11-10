"use client";

/**
 * Client half of the coach-student-controls harness (see page.tsx): the REAL
 * CreatorIdentityBlock and its coach controls over an in-memory fake of the
 * contract K3 routes. `window.fetch` is replaced during the first render, so
 * nothing reaches the network. A `state` other than "chips" drives the real
 * UI into it after load (clicks and typing on the rendered controls), so every
 * capture shows what a coach would see.
 */
import { useCallback, useEffect, useState } from "react";
import { CreatorIdentityBlock, type CreatorIdentityAccount } from "@/components/org/CreatorIdentityBlock";
import type {
  AccountSyncHealth,
  ActiveDeal,
  ArchivedDeal,
  CoachDeal,
  JoinableDeal,
  PartnerAccount,
  StudentAccount,
} from "@/components/org/coach-api";
import type { CreatorNowFacts } from "@/lib/org/creator-now";

import { HARNESS_STATES, type HarnessState } from "./states";

const CREATOR_ID = "maya-1";
const V1 = "2026-11-02T10:00:00.000Z";

const HOUR = 3_600_000;
const hoursAgo = (h: number) => new Date(Date.now() - h * HOUR).toISOString();
/** A healthy account last synced `h` hours ago (null: never). */
const synced = (h: number | null): AccountSyncHealth => ({
  lastSyncedAt: h === null ? null : hoursAgo(h),
  failingSince: null,
  errorKind: null,
  failCount: 0,
});
const failing = (kind: AccountSyncHealth["errorKind"], sinceH: number, lastH: number | null): AccountSyncHealth => ({
  lastSyncedAt: lastH === null ? null : hoursAgo(lastH),
  failingSince: hoursAgo(sinceH),
  errorKind: kind,
  failCount: 4,
});

const BASE_DEAL: Omit<CoachDeal, "id" | "name"> = {
  updatedAt: V1,
  description: "",
  color: "#0a66ed",
  defaultHashtags: null,
  dailyVideos: 1,
  paymentPerVideo: null,
  basePayMinViews: 0,
  viewBonuses: null,
  viewBonusMode: "REPLACE",
  cpmRate: null,
  cpmViewUnit: 1000,
  cpmCapViews: null,
  cpmTiers: null,
  cpmMode: "ADD",
  cpmMinViews: null,
  tierEvaluationMode: "PER_VIDEO",
  viewAggregationMode: "HIGHEST",
  viewFreezeDays: null,
  retainerEnabled: false,
  retainerAmount: null,
  flatRateEnabled: false,
  flatRateAmount: null,
};

function seed() {
  const deals: CoachDeal[] = [
    {
      ...BASE_DEAL,
      id: "d-spring",
      name: "Spring Push",
      description: "Hook in the first second, product on screen by 0:03.",
      defaultHashtags: "#ugc #springpush @acme",
      dailyVideos: 2,
      paymentPerVideo: 25,
      viewBonuses: [
        { views: 10_000, bonus: 15 },
        { views: 100_000, bonus: 60 },
      ],
      viewBonusMode: "ADD",
    },
    // No account on it yet: no Videos filter lists it.
    { ...BASE_DEAL, id: "d-study", name: "Study Content", color: "#10b981" },
  ];
  // Brand-sponsored deals the student joined: not coach-editable, so not in dealTerms.
  const brandDeals: CoachDeal[] = [
    {
      ...BASE_DEAL,
      id: "d-acme",
      name: "Acme Q4 Launch",
      color: "#e11d48",
      defaultHashtags: "#acme #ad @acme",
      dailyVideos: 2,
      paymentPerVideo: 40,
      basePayMinViews: 1000,
      viewBonuses: [{ views: 50_000, bonus: 20 }],
      viewBonusMode: "ADD",
    },
  ];
  const archived: ArchivedDeal[] = [
    { id: "d-summer", name: "Summer Reels", archivedAt: "2026-09-30T12:00:00.000Z" },
    { id: "d-holiday", name: "Holiday Haul", archivedAt: "2026-01-12T12:00:00.000Z" },
  ];
  const accounts: StudentAccount[] = [
    { id: "a-ig", platform: "INSTAGRAM", username: "maya.chen", kind: "LOGIN", campaignId: "d-spring", profileUrl: "https://www.instagram.com/maya.chen/", sync: synced(3) },
    // Post for Me's stand-in for a TikTok with no handle: shown as "TikTok account".
    { id: "a-tt-id", platform: "TIKTOK", username: "spc_tclXIrbK3fRx", kind: "LOGIN", campaignId: "d-spring", profileUrl: "https://www.tiktok.com/@maya.daily", sync: synced(2) },
    { id: "a-yt", platform: "YOUTUBE", username: "mayamakes", kind: "TRACKING", campaignId: "d-spring", sync: synced(5) },
    { id: "a-ig2", platform: "INSTAGRAM", username: "maya.studio", kind: "LOGIN", campaignId: "d-acme", needsReauth: true, sync: synced(26) },
    // A second provider-id TikTok: the two read "TikTok account · 3fRx" / "· uIoP".
    // Its server link was built from the id (tiktok.com/@spc_…): never linked.
    { id: "a-tt-id2", platform: "TIKTOK", username: "spc_9QwErTy7uIoP", kind: "LOGIN", campaignId: "d-acme", profileUrl: "https://www.tiktok.com/@spc_9QwErTy7uIoP", sync: synced(5) },
    // Not on a UGC deal: one on none (never read yet), one left on an archived BRAND deal.
    { id: "a-tt", platform: "TIKTOK", username: "maya.clips", kind: "TRACKING", campaignId: null, sync: synced(null) },
    { id: "a-fb", platform: "FACEBOOK", username: "Maya Chen Studio", kind: "LOGIN", campaignId: "d-fall", sync: synced(30) },
    // On THIS community's program row (joining put it there): on no UGC deal,
    // and the coach may move it onto one (owner, 2026-11-10).
    { id: "a-ugm", platform: "TIKTOK", username: "maya.ugm", kind: "LOGIN", campaignId: "d-ugm", onProgramRow: true, ownProgramRow: true, sync: synced(4) },
    // On ANOTHER community's program row: only the student moves it.
    { id: "a-cat", platform: "INSTAGRAM", username: "maya.catalyst", kind: "LOGIN", campaignId: "d-catalyst", onProgramRow: true, sync: synced(6) },
  ];
  const partners: PartnerAccount[] = [];
  // A brand deal they joined, since archived: never in Archived (n) (restore is
  // personal deals only), but an account left on it may be moved off.
  const archivedBrand = [{ id: "d-fall", name: "Fall Brand Push" }];
  return {
    deals,
    brandDeals,
    archived,
    archivedBrand,
    accounts,
    partners,
    /** The oldest last sync over the accounts with posts (the server's dataAsOf). */
    dataAsOf: hoursAgo(30) as string | null,
    cap: false,
    conflict: false,
    bindFail: false,
    noJoinable: false,
    n: 0,
    views: 48_200,
    /** What POST .../refresh answers: a 200, a never-ending sync, a 429 or a 500. */
    refresh: "ok" as "ok" | "hang" | "limited" | "error",
  };
}

/** The open deals the student can join (GET .../joinable). Logos are null: no network. */
const JOINABLE: JoinableDeal[] = [
  {
    id: "m-glow",
    name: "Glow Serum Launch",
    description: "Morning routine with the serum on screen.",
    color: "#e11d48",
    logoUrl: null,
    brandLabel: "Lumi Skin",
    niche: "Beauty",
    brandSponsored: true,
    paymentPerVideo: 30,
    basePayMinViews: 1000,
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    viewBonuses: [
      { views: 50_000, bonus: 20 },
      { views: 250_000, bonus: 75 },
    ],
    defaultHashtags: "#lumiskin #glowserum #ad @lumiskin",
    dailyVideos: 2,
  },
  {
    id: "m-campus",
    name: "Campus Creators",
    description: null,
    color: "#7c3aed",
    logoUrl: null,
    brandLabel: "Ripple UGC deal",
    niche: "Education",
    brandSponsored: false,
    paymentPerVideo: null,
    basePayMinViews: 0,
    cpmRate: 1.5,
    cpmViewUnit: 1000,
    cpmCapViews: 500_000,
    viewBonuses: [],
    defaultHashtags: "#studytok #campus",
    dailyVideos: 1,
  },
  {
    id: "m-dorm",
    name: "Back-to-School Dorm Essentials Holiday Mega Series",
    description: null,
    color: "#f59e0b",
    logoUrl: null,
    brandLabel: "Nest & Co. Home Goods International",
    niche: "Lifestyle",
    brandSponsored: true,
    paymentPerVideo: 12.5,
    basePayMinViews: 0,
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    viewBonuses: [],
    defaultHashtags: null,
    dailyVideos: 3,
  },
  {
    id: "m-snack",
    name: "Snack Swap Challenge",
    description: null,
    color: "#0ea5e9",
    logoUrl: null,
    brandLabel: "Crunchly",
    niche: null,
    brandSponsored: true,
    paymentPerVideo: null,
    basePayMinViews: 0,
    cpmRate: null,
    cpmViewUnit: 1000,
    cpmCapViews: null,
    viewBonuses: [],
    defaultHashtags: "#crunchly",
    dailyVideos: 1,
  },
];

let store = seed();

const NOW: CreatorNowFacts = {
  status: null,
  tracker: { light: "GREEN", startDate: null, milestone: "First 10 videos", notes: null, phase: null },
  dayN: 27,
  roadmap: { done: 5, total: 12, overdue: 0 },
  lastCheckIn: null,
  videosLast7d: 6,
  openAlerts: [],
};

const CAP_SENTENCE = "Maya is on Lite, which includes 1 UGC deal, and they have 2. They can upgrade, or you can archive one.";

const PROGRAM = { id: "d-ugm", name: "UGM Program" };
const TRACKING_ON_BRAND = "A username-only account can't be attached to a brand-sponsored UGC deal. Connect the account with login first.";

function activeDeals(): ActiveDeal[] {
  const count = (id: string) => store.accounts.filter((a) => a.campaignId === id).length;
  return [
    ...store.deals.map((d) => ({ ...d, editable: true, brandSponsored: false, accountCount: count(d.id) })),
    ...store.brandDeals.map((d) => ({ ...d, editable: false, brandSponsored: true, accountCount: count(d.id) })),
  ].sort((a, b) => a.name.localeCompare(b.name));
}

function payload() {
  // The creator's account list: login accounts only (a tracking-only row the
  // list lacks still gets a chip, from studentAccounts).
  // A boosted account is in it too (the server lists every handle).
  const accounts: CreatorIdentityAccount[] = [
    ...store.accounts
      .filter((a) => a.kind === "LOGIN" || a.platform === "TIKTOK")
      .map((a) => ({
        platform: a.platform,
        username: a.username,
        profileUrl: a.profileUrl ?? null,
        needsReauth: a.needsReauth,
        sync: a.sync,
        onProgramRow: a.onProgramRow,
        twinGroup: a.twinGroup ?? null,
      })),
    ...store.partners.map((p) => ({ platform: p.platform, username: p.username, profileUrl: null, sync: synced(null) })),
  ];
  const bound = new Set(store.accounts.map((a) => a.campaignId));
  return {
    creator: {
      id: CREATOR_ID,
      name: "Maya Chen",
      username: "maya.chen",
      image: null,
      joinedAt: "2026-10-07T15:00:00.000Z",
      totalViews: store.views,
      publicProfileUrl: "/portfolio/maya-chen",
      brands: ["Acme"],
      accounts,
    },
    now: NOW,
    // The Videos filter: every live deal an account is on (never the program
    // row, since the sync-health payload), plus every coach-editable deal.
    campaignOptions: [
      ...store.brandDeals.filter((d) => bound.has(d.id)).map((d) => ({ id: d.id, name: d.name })),
      ...store.deals.map((d) => ({ id: d.id, name: d.name })),
    ],
    dealTerms: store.deals,
    activeDeals: activeDeals(),
    archivedDeals: store.archived,
    archivedBrandDeals: store.archivedBrand,
    studentAccounts: store.accounts,
    partnerAccounts: store.partners,
    dataAsOf: store.dataAsOf,
    dailySyncHourUtc: 9,
  };
}

/**
 * The sync-health story (sync, sync-panel, sync-readonly): on Spring Push a
 * healthy login, a login whose sync fails on auth, a tracking-only handle the
 * scraper cannot read and a TikTok connected twice; off it the program row's
 * account and a boosted account that no longer syncs.
 */
function syncStory(state: HarnessState) {
  if (!state.startsWith("sync")) return;
  store.accounts = store.accounts.flatMap((a) => {
    if (a.id === "a-ig2") return [{ ...a, campaignId: "d-spring", sync: failing("auth", 72, 96) }];
    if (a.id === "a-yt") return [{ ...a, sync: failing("payload", 50, null) }];
    if (a.id === "a-tt-id") {
      return [
        { ...a, twinGroup: "a-tt-id" },
        // The older connection of the same TikTok: folded into the one above.
        { ...a, id: "a-tt-id-b", username: "spc_Hq2LmN8pZw4v", twinGroup: "a-tt-id", sync: failing("auth", 30, 34) },
      ];
    }
    return [a];
  });
  store.partners = [{ id: "a-boost", platform: "INSTAGRAM", username: "maya.boosted", lastSyncedAt: hoursAgo(41 * 24) }];
  store.dataAsOf = hoursAgo(96);
}

const stamp = () => new Date(Date.parse(V1) + ++store.n * 60_000).toISOString();

/** Deal chips at 1 and 6 deals (the coach row wraps; a long name truncates). */
function sizeDeals(state: HarnessState) {
  if (state === "chips-one") {
    store.deals = store.deals.filter((d) => d.id === "d-spring");
    store.brandDeals = [];
    store.archived = [];
  }
  if (state === "chips-six") {
    store.deals = [
      ...store.deals,
      { ...BASE_DEAL, id: "d-campus", name: "Campus Creators", color: "#7c3aed" },
      { ...BASE_DEAL, id: "d-morning", name: "Morning Routine Shorts", color: "#f59e0b" },
    ];
    store.brandDeals = [
      ...store.brandDeals,
      { ...BASE_DEAL, id: "d-dorm", name: "Back-to-School Dorm Essentials Holiday Mega Series", color: "#0ea5e9", paymentPerVideo: 12.5 },
    ];
  }
}

let installed = false;
function installFakeServer(state: HarnessState) {
  if (installed || typeof window === "undefined") return;
  installed = true;
  store = seed();
  sizeDeals(state);
  syncStory(state);
  store.cap = state === "cap";
  store.conflict = state === "conflict";
  store.bindFail = state === "bind-errors";
  store.noJoinable = state === "join-empty";
  store.refresh =
    state === "refresh-running" ? "hang" : state === "refresh-limited" ? "limited" : state === "refresh-error" ? "error" : "ok";
  const real = window.fetch.bind(window);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(raw, window.location.origin);
    if (!url.pathname.startsWith("/api/")) return real(input as RequestInfo, init);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const path = url.pathname;
    await new Promise((r) => setTimeout(r, method === "GET" ? 60 : 200));

    if (path === `/api/community/creators/${CREATOR_ID}`) return json(payload());
    if (path === "/api/org/member-statuses") return json({ statuses: [] });

    const base = `/api/org/members/${CREATOR_ID}`;
    if (path === `${base}/refresh`) {
      if (method === "GET") {
        return json({ remainingToday: 3, lastRefreshedAt: new Date(Date.now() - 5 * 60_000).toISOString() });
      }
      if (store.refresh === "hang") return new Promise<Response>(() => {});
      if (store.refresh === "limited") {
        return json({ error: "Maya's accounts were refreshed 5 times today", retryAfterSec: 6_900, remainingToday: 0 }, 429);
      }
      if (store.refresh === "error") return json({ error: "Sync failed" }, 500);
      store.views = 51_900;
      return json({ synced: 42, accounts: 6, refreshedAt: new Date().toISOString(), remainingToday: 2 });
    }
    // Moves the picked accounts onto `dealId`; the bind-errors state refuses @maya.chen.
    const bind = (dealId: string) => {
      const ids = Array.isArray(body.accountIds) ? (body.accountIds as string[]) : [];
      const failed: string[] = store.bindFail ? ids.filter((id) => id === "a-ig") : [];
      store.accounts = store.accounts.map((a) =>
        ids.includes(a.id) && !failed.includes(a.id) ? { ...a, campaignId: dealId } : a,
      );
      return failed.map((accountId) => ({ accountId, error: "This account changed since you opened it." }));
    };
    if (path === `${base}/joinable` && method === "GET") {
      const held = new Set([...store.deals, ...store.brandDeals].map((d) => d.id));
      return json({ deals: store.noJoinable ? [] : JOINABLE.filter((j) => !held.has(`r-${j.id}`)) });
    }
    if (path === `${base}/deals/join` && method === "POST") {
      const m = JOINABLE.find((j) => j.id === body.masterId);
      if (!m) return json({ error: "This UGC deal is no longer open." }, 404);
      const id = `r-${m.id}`;
      if ([...store.deals, ...store.brandDeals].some((d) => d.id === id)) {
        return json({ error: "They already have this UGC deal." }, 409);
      }
      if (m.brandSponsored) {
        store.brandDeals = [
          ...store.brandDeals,
          {
            ...BASE_DEAL,
            id,
            name: m.name,
            color: m.color,
            defaultHashtags: m.defaultHashtags,
            dailyVideos: m.dailyVideos,
            paymentPerVideo: m.paymentPerVideo,
            basePayMinViews: m.basePayMinViews,
            viewBonuses: m.viewBonuses,
            updatedAt: stamp(),
          },
        ];
        const bindErrors = bind(id);
        return json({ deal: { id, name: m.name, brandSponsored: true, updatedAt: stamp() }, bindErrors }, 201);
      }
      const edits = (body.edits ?? {}) as Partial<CoachDeal>;
      const deal: CoachDeal = {
        ...BASE_DEAL,
        name: m.name,
        color: m.color,
        defaultHashtags: m.defaultHashtags,
        dailyVideos: m.dailyVideos,
        paymentPerVideo: m.paymentPerVideo,
        basePayMinViews: m.basePayMinViews,
        cpmRate: m.cpmRate,
        cpmViewUnit: m.cpmViewUnit,
        cpmCapViews: m.cpmCapViews,
        viewBonuses: m.viewBonuses,
        ...edits,
        id,
        updatedAt: stamp(),
      };
      store.deals = [...store.deals, deal];
      const bindErrors = bind(id);
      return json({ deal: { ...deal, brandSponsored: false }, bindErrors }, 201);
    }
    if (path === `${base}/deals` && method === "POST") {
      if (store.cap) return json({ error: CAP_SENTENCE, code: "DEAL_CAP" }, 403);
      const name = String(body.name ?? "").trim();
      if (store.deals.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
        return json({ error: "A UGC deal with this name already exists" }, 409);
      }
      const { accountIds: _ids, ...fields } = body;
      void _ids;
      const deal: CoachDeal = {
        ...BASE_DEAL,
        ...(fields as Partial<CoachDeal>),
        id: `d-new-${store.n}`,
        name,
        updatedAt: stamp(),
        dailyVideos: Number(body.dailyVideos ?? 1),
        defaultHashtags: typeof body.defaultHashtags === "string" ? body.defaultHashtags : null,
      };
      store.deals = [...store.deals, deal];
      return json({ deal, bindErrors: bind(deal.id) }, 201);
    }
    const archive = path.match(new RegExp(`^${base}/deals/([^/]+)/archive$`));
    if (archive) {
      const id = archive[1];
      if (method === "POST") {
        const d = store.deals.find((x) => x.id === id);
        if (!d) return json({ error: "Not found" }, 404);
        store.deals = store.deals.filter((x) => x.id !== id);
        store.archived = [...store.archived, { id, name: d.name, archivedAt: new Date().toISOString() }];
        return json({ ok: true });
      }
      if (store.cap) return json({ error: CAP_SENTENCE, code: "DEAL_CAP" }, 403);
      const a = store.archived.find((x) => x.id === id);
      if (!a) return json({ error: "Not found" }, 404);
      store.archived = store.archived.filter((x) => x.id !== id);
      store.deals = [...store.deals, { ...BASE_DEAL, id, name: a.name, updatedAt: stamp() }];
      return json({ ok: true });
    }
    const deal = path.match(new RegExp(`^${base}/deals/([^/]+)$`));
    if (deal && method === "PATCH") {
      const d = store.deals.find((x) => x.id === deal[1]);
      if (!d) return json({ error: "Not found" }, 404);
      if (store.conflict || body.expectedUpdatedAt !== d.updatedAt) {
        // Someone else saved first: the stored version moves on.
        const theirs = { ...d, description: "Their newer brief.", updatedAt: stamp() };
        store.deals = store.deals.map((x) => (x.id === d.id ? theirs : x));
        store.conflict = false;
        return json({ error: "This UGC deal changed since you opened it." }, 409);
      }
      const { expectedUpdatedAt: _v, ...fields } = body;
      void _v;
      const next = { ...d, ...fields, updatedAt: stamp() } as CoachDeal;
      store.deals = store.deals.map((x) => (x.id === d.id ? next : x));
      return json({ deal: next });
    }
    if (path === `${base}/accounts` && method === "POST") {
      const handle = String(body.handle ?? "");
      const platform = String(body.platform ?? "");
      const label = platform === "TIKTOK" ? "TikTok" : platform === "YOUTUBE" ? "YouTube" : "Instagram";
      if (store.accounts.some((a) => a.platform === platform && a.username.toLowerCase() === handle.toLowerCase())) {
        return json({ error: `@${handle} is already connected.`, code: "ALREADY_CONNECTED" }, 409);
      }
      if (handle.toLowerCase() === "taken") {
        return json({ error: `@${handle} is connected to another Ripple account.`, code: "HELD_BY_OTHER_USER" }, 409);
      }
      const campaignId = typeof body.campaignId === "string" ? body.campaignId : null;
      if (campaignId && store.brandDeals.some((d) => d.id === campaignId)) return json({ error: TRACKING_ON_BRAND }, 400);
      const account: StudentAccount = {
        id: `a-new-${++store.n}`,
        platform,
        username: handle,
        kind: "TRACKING",
        campaignId,
      };
      store.accounts = [...store.accounts, account];
      const warning = handle.includes("typo") ? `We couldn't find @${handle} on ${label}. Check the spelling.` : undefined;
      return json({ account, ...(warning ? { warning } : {}) }, 201);
    }
    const account = path.match(new RegExp(`^${base}/accounts/([^/]+)$`));
    if (account) {
      const a = store.accounts.find((x) => x.id === account[1]);
      if (!a) return json({ error: "Not found" }, 404);
      if (method === "PATCH") {
        // The server's rules: any active deal, never the program row; a
        // tracking-only account never onto a brand's deal.
        const to = (body.campaignId as string | null) ?? null;
        const active = activeDeals();
        if (a.campaignId === PROGRAM.id) return json({ error: "This account is on a UGC deal you can't change." }, 403);
        if (to && !active.some((d) => d.id === to)) return json({ error: "UGC deal not found" }, 404);
        if (to && a.kind === "TRACKING" && active.some((d) => d.id === to && d.brandSponsored)) {
          return json({ error: TRACKING_ON_BRAND }, 403);
        }
        const next = { ...a, campaignId: to };
        store.accounts = store.accounts.map((x) => (x.id === a.id ? next : x));
        return json({ account: next });
      }
      if (a.kind === "LOGIN") return json({ error: "Only the student can disconnect a logged-in account." }, 403);
      store.accounts = store.accounts.filter((x) => x.id !== a.id);
      return json({ ok: true });
    }
    return json({ error: "not stubbed" }, 404);
  }) as typeof window.fetch;
}

// ── Driving the real UI into a state ─────────────────────────────────────────

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `text` matches the whole text; `~text` matches text it contains. */
async function find(selector: string, text?: string): Promise<HTMLElement> {
  const has = (el: HTMLElement) =>
    !text || (text.startsWith("~") ? (el.textContent ?? "").includes(text.slice(1)) : el.textContent?.trim() === text);
  for (let i = 0; i < 60; i++) {
    const all = Array.from(document.querySelectorAll<HTMLElement>(selector));
    const hit = all.find(has);
    if (hit) return hit;
    await sleep(50);
  }
  throw new Error(`harness: ${selector} ${text ?? ""} never appeared`);
}

async function click(selector: string, text?: string) {
  (await find(selector, text)).click();
  await sleep(150);
}

/** Type into a React-controlled field (the native setter, then an input event). */
async function type(selector: string, value: string) {
  const el = (await find(selector)) as HTMLInputElement | HTMLTextAreaElement;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(100);
}

/** A row's checkbox, by text in the row. */
async function check(rowSelector: string, text: string) {
  (await find(rowSelector, text)).querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
  await sleep(100);
}

async function scrollTo(selector: string) {
  (await find(selector)).scrollIntoView({ block: "start" });
  await sleep(150);
}

const ADD = '[data-testid="add-deal-panel"]';
const JOIN_TAB = `${ADD} [role="tabpanel"][aria-label="Join a UGC deal"]`;
const CREATE_TAB = `${ADD} [role="tabpanel"][aria-label="Create your own"]`;

async function openAdd(tab: "join" | "create" = "join") {
  await click('[data-testid="add-deal"]');
  if (tab === "create") await click(`${ADD} [role="tab"]`, "Create your own");
}

const REFRESH = '[data-testid="refresh-student"]';
const chip = (id: string) => `[data-testid="deal-chip"][data-deal-id="${id}"]`;
const DEAL = '[data-testid="deal-editor"]';
const LINK = `${DEAL} [data-testid="deal-link"]`;

async function openUsernameAdd(dealId: string) {
  await click(chip(dealId));
  await click(`${LINK} [data-testid="add-by-username"]`);
}

async function drive(state: HarnessState) {
  switch (state) {
    case "join-list":
      await openAdd();
      await find(`${JOIN_TAB} [data-testid="joinable-row"]`);
      return;
    case "join-empty":
      await openAdd();
      await find('[data-testid="join-empty"]');
      return;
    case "join-sponsored":
      await openAdd();
      return click(`${JOIN_TAB} [data-testid="joinable-row"]`, "~Glow Serum Launch");
    case "join-open":
      await openAdd();
      return click(`${JOIN_TAB} [data-testid="joinable-row"]`, "~Campus Creators");
    case "accounts-brand-disabled":
      await openAdd();
      await click(`${JOIN_TAB} [data-testid="joinable-row"]`, "~Glow Serum Launch");
      return scrollTo(`${JOIN_TAB} [data-testid="add-deal-accounts"]`);
    case "bind-errors":
      await openAdd();
      await click(`${JOIN_TAB} [data-testid="joinable-row"]`, "~Campus Creators");
      await check(`${JOIN_TAB} [data-testid="pick-account-row"]`, "~@maya.chen");
      await check(`${JOIN_TAB} [data-testid="pick-account-row"]`, "~@maya.clips");
      await click(`${JOIN_TAB} button`, "Join for Maya");
      await find('[data-testid="add-deal-bind-errors"]');
      return;
    case "create-full":
      await openAdd("create");
      await type(`${CREATE_TAB} input[placeholder="e.g. Study Content"]`, "Back to School");
      await click(`${CREATE_TAB} button[aria-label="More posts per day"]`);
      await type(`${CREATE_TAB} input[placeholder="#brand #ugc @brand"]`, "#bts #dorm @acme");
      await type(`${CREATE_TAB} input[aria-label="Base pay per video"]`, "25");
      await check(`${CREATE_TAB} [data-testid="pick-account-row"]`, "~@maya.chen");
      await check(`${CREATE_TAB} [data-testid="pick-account-row"]`, "~@maya.clips");
      return;
    case "editor":
      return click(chip("d-spring"));
    case "editor-revenue":
      await click(chip("d-spring"));
      await click(`${DEAL} [data-testid="revenue-tracking-card"] button`, "Edit");
      return scrollTo(`${DEAL} [data-testid="revenue-tracking-card"]`);
    case "deal-brand":
      return click(chip("d-acme"));
    case "deal-link":
      await openUsernameAdd("d-spring");
      await find(`${LINK} [data-testid="add-by-username-form"]`);
      return scrollTo(LINK);
    case "deal-empty":
      return click(chip("d-study"));
    case "link-pick":
      return click('[data-testid="unlinked-accounts"]');
    case "conflict":
      await click(chip("d-spring"));
      await type(`${DEAL} [data-testid="deal-details-card"] input`, "Spring Push v2");
      await click(`${DEAL} [data-testid="deal-details-card"] button[type="submit"]`);
      return scrollTo(`${DEAL} [data-testid="deal-editor-error"]`);
    case "add-deal":
      await openAdd("create");
      return type(`${CREATE_TAB} input[placeholder="e.g. Study Content"]`, "Back to School");
    case "cap":
      await openAdd("create");
      await type(`${CREATE_TAB} input[placeholder="e.g. Study Content"]`, "Back to School");
      await click(`${CREATE_TAB} button`, "Add UGC deal");
      return scrollTo(`${CREATE_TAB} [data-testid="add-deal-error"]`);
    case "handle-error":
      await openUsernameAdd("d-spring");
      await type(`${LINK} input[placeholder="@username or profile link"]`, "maya chen!");
      await click(`${LINK} button[type="submit"]`);
      return scrollTo(LINK);
    case "handle-warning":
      await openUsernameAdd("d-study");
      await type(`${LINK} input[placeholder="@username or profile link"]`, "https://www.instagram.com/maya.typo/");
      await click(`${LINK} button[type="submit"]`);
      await find(`${DEAL} [data-testid="account-row-warning"]`);
      return;
    case "archived":
      return click('[data-testid="archived-deals"]');
    case "sync-panel":
      return click(chip("d-spring"));
    case "sync-link":
      await click(chip("d-spring"));
      return scrollTo(LINK);
    case "refresh-idle":
      // The title is set once the GET answers.
      for (let i = 0; i < 40 && !(await find(REFRESH)).title.startsWith("Last refreshed"); i++) await sleep(50);
      return;
    case "refresh-running":
      await click(REFRESH);
      await find(`${REFRESH}[aria-busy="true"]`);
      return;
    case "refresh-success":
      await click(REFRESH);
      await find("body *", "~Updated 42 videos");
      return;
    case "refresh-limited":
      await click(REFRESH);
      await find("body *", "~Try again in 2 hours");
      return;
    case "refresh-error":
      await click(REFRESH);
      await find("body *", "~Couldn't refresh");
      return;
    default:
      return;
  }
}

type Payload = ReturnType<typeof payload>;

export function CoachStudentControlsStates({ state }: { state: HarnessState }) {
  installFakeServer(state);
  const [data, setData] = useState<Payload | null>(null);
  const load = useCallback(async () => {
    const res = await fetch(`/api/community/creators/${CREATOR_ID}`);
    setData((await res.json()) as Payload);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const [driven, setDriven] = useState(false);
  useEffect(() => {
    if (!data || driven) return;
    setDriven(true);
    void drive(state).then(() => document.body.setAttribute("data-harness-ready", state));
  }, [data, driven, state]);

  return (
    <div className="min-h-screen bg-[var(--background)] px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-6xl space-y-4">
        <nav aria-label="Harness states" className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-themed-dim">
          {/* Plain links: a full load gives each state a fresh fake server. */}
          {HARNESS_STATES.map((s) => (
            <a
              key={s}
              href={`?state=${s}`}
              className={s === state ? "font-semibold text-themed" : "hover:text-themed"}
            >
              {s}
            </a>
          ))}
        </nav>
        {data && (
          <CreatorIdentityBlock
            orgKind="community"
            creatorId={CREATOR_ID}
            name={data.creator.name}
            username={data.creator.username}
            image={data.creator.image}
            joinedAt={data.creator.joinedAt}
            totalViews={data.creator.totalViews}
            publicProfileUrl={data.creator.publicProfileUrl}
            accounts={data.creator.accounts}
            deals={data.campaignOptions}
            brands={data.creator.brands}
            now={data.now}
            readOnly={state === "readonly" || state === "sync-readonly"}
            dealTerms={data.dealTerms}
            activeDeals={data.activeDeals}
            archivedBrandDeals={data.archivedBrandDeals}
            archivedDeals={data.archivedDeals}
            studentAccounts={data.studentAccounts}
            partnerAccounts={data.partnerAccounts}
            dataAsOf={data.dataAsOf}
            dailySyncHourUtc={data.dailySyncHourUtc}
            onDealsChanged={() => void load()}
            onStale={() => void load()}
            onRefreshed={() => void load()}
          />
        )}
      </div>
    </div>
  );
}
