/**
 * D10: a tracking-only (PUBLIC_HANDLE) row retires when the student logs in to
 * the same account. Driven against an in-memory ConnectedAccount table that
 * honours the where shapes the module sends, so "untouched" is behaviour.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";

interface Row {
  id: string;
  userId: string;
  platform: string;
  username: string;
  provider: string;
  accessToken: string;
  campaignId: string | null;
  disconnectedAt: Date | null;
}

interface Campaign {
  id: string;
  userId: string;
  fulfilment: string;
  archivedAt: null;
  masterCampaignId: null;
}

const state = vi.hoisted(() => ({
  rows: [] as Row[],
  campaigns: [] as Campaign[],
  raw: [] as string[],
  transactions: 0,
  failWrites: false,
}));

type Where = Record<string, unknown>;

function matches(r: Row, where: Where): boolean {
  for (const [key, want] of Object.entries(where)) {
    if (key === "OR") {
      if (!(want as Where[]).some((alt) => matches(r, alt))) return false;
      continue;
    }
    const have = (r as unknown as Record<string, unknown>)[key];
    if (want && typeof want === "object" && !(want instanceof Date)) {
      const w = want as Where;
      if ("equals" in w) {
        const equals = String(w.equals);
        const ok =
          w.mode === "insensitive"
            ? String(have).toLowerCase() === equals.toLowerCase()
            : have === equals;
        if (!ok) return false;
        continue;
      }
      if ("in" in w) {
        if (!(w.in as unknown[]).includes(have)) return false;
        continue;
      }
    }
    if (have !== want) return false;
  }
  return true;
}

const tx = {
  $executeRaw: async (strings: TemplateStringsArray) => {
    state.raw.push(strings.join("?"));
    return 0;
  },
  connectedAccount: {
    findMany: async ({ where }: { where: Where }) =>
      state.rows
        .filter((r) => matches(r, where))
        .map((r) => ({ id: r.id, campaignId: r.campaignId })),
    findUnique: async ({ where }: { where: { id: string } }) => {
      const r = state.rows.find((x) => x.id === where.id);
      return r ? { accessToken: r.accessToken } : null;
    },
    updateMany: async ({ where, data }: { where: Where; data: Partial<Row> }) => {
      if (state.failWrites) throw new Error("write failed");
      const hit = state.rows.filter((r) => matches(r, where));
      for (const r of hit) Object.assign(r, data);
      return { count: hit.length };
    },
  },
  campaign: {
    findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
      state.campaigns.filter((c) => where.id.in.includes(c.id)),
  },
};

// Getters: `tx` is read at call time, after this module has initialised.
vi.mock("@/lib/prisma", () => ({
  prisma: {
    get connectedAccount() {
      return tx.connectedAccount;
    },
    $transaction: async (fn: (t: typeof tx) => unknown) => {
      state.transactions += 1;
      return fn(tx);
    },
  },
}));

import {
  loginHandle,
  retireMatchingPublicHandle,
  retireMatchingPublicHandleAfterConnect,
} from "@/lib/connected-account/public-handle-upgrade";

const NOW = new Date("2026-11-03T12:00:00Z");

function row(over: Partial<Row> & { id: string }): Row {
  return {
    userId: "student",
    platform: "INSTAGRAM",
    username: "maya.ugc",
    provider: "PUBLIC_HANDLE",
    accessToken: "",
    campaignId: null,
    disconnectedAt: null,
    ...over,
  };
}

function login(over: Partial<Row> = {}): Row {
  return row({ id: "login", provider: "META_DIRECT", accessToken: "gcm:x", ...over });
}

function campaign(id: string, fulfilment = "NORMAL"): Campaign {
  return { id, userId: "student", fulfilment, archivedAt: null, masterCampaignId: null };
}

const find = (id: string) => state.rows.find((r) => r.id === id)!;

const retire = (over: Partial<Parameters<typeof retireMatchingPublicHandle>[1]> = {}) =>
  retireMatchingPublicHandle(tx as unknown as Prisma.TransactionClient, {
    userId: "student",
    platform: "INSTAGRAM",
    username: "maya.ugc",
    loginAccountId: "login",
    now: NOW,
    ...over,
  });

beforeEach(() => {
  state.rows = [];
  state.campaigns = [campaign("deal_a"), campaign("deal_b")];
  state.raw = [];
  state.transactions = 0;
  state.failWrites = false;
});

describe("retireMatchingPublicHandle", () => {
  it("retires the handle row and moves its UGC deal onto a login row that has none", async () => {
    state.rows.push(row({ id: "h1", campaignId: "deal_a" }), login());

    const res = await retire();

    expect(res).toEqual({ retiredAccountIds: ["h1"], movedCampaignId: "deal_a", failed: false });
    expect(find("h1")).toMatchObject({ disconnectedAt: NOW, campaignId: null });
    expect(find("login")).toMatchObject({ campaignId: "deal_a", disconnectedAt: null });
  });

  it("keeps the login row's own UGC deal; the handle row still retires with no deal", async () => {
    state.rows.push(row({ id: "h1", campaignId: "deal_a" }), login({ campaignId: "deal_b" }));

    const res = await retire();

    expect(res.movedCampaignId).toBeNull();
    expect(find("login").campaignId).toBe("deal_b");
    expect(find("h1")).toMatchObject({ disconnectedAt: NOW, campaignId: null });
  });

  it("matches the username case-insensitively, with or without a stored @", async () => {
    state.rows.push(row({ id: "h1", username: "Maya.UGC" }), row({ id: "h2", username: "@MAYA.ugc", platform: "INSTAGRAM" }), login());

    const res = await retire({ username: "maya.ugc" });

    expect(res.retiredAccountIds.sort()).toEqual(["h1", "h2"]);
  });

  it("leaves a different username untouched", async () => {
    state.rows.push(row({ id: "other", username: "someone.else", campaignId: "deal_a" }), login());

    const res = await retire();

    expect(res.retiredAccountIds).toEqual([]);
    expect(find("other")).toMatchObject({ disconnectedAt: null, campaignId: "deal_a" });
    expect(find("login").campaignId).toBeNull();
  });

  it("leaves another user's handle row untouched", async () => {
    state.rows.push(row({ id: "theirs", userId: "someone", campaignId: "deal_a" }), login());

    await retire();

    expect(find("theirs")).toMatchObject({ disconnectedAt: null, campaignId: "deal_a" });
  });

  it("leaves another platform and legacy PARTNER rows untouched", async () => {
    state.rows.push(
      row({ id: "tt", platform: "TIKTOK" }),
      row({ id: "partner", provider: "PARTNER", campaignId: "deal_a" }),
      login(),
    );

    await retire();

    expect(find("tt").disconnectedAt).toBeNull();
    expect(find("partner")).toMatchObject({ disconnectedAt: null, campaignId: "deal_a" });
  });

  it("is a no-op the second time", async () => {
    state.rows.push(row({ id: "h1", campaignId: "deal_a" }), login());
    await retire();
    const raw = state.raw.length;

    const again = await retire({ now: new Date("2026-11-04T00:00:00Z") });

    expect(again).toEqual({ retiredAccountIds: [], movedCampaignId: null, failed: false });
    expect(find("h1").disconnectedAt).toEqual(NOW);
    expect(state.raw.length).toBe(raw);
  });

  it("never moves a handle row off an admin-controlled deal", async () => {
    state.campaigns.push(campaign("deal_boosted", "BOOSTED"));
    state.rows.push(row({ id: "h1", campaignId: "deal_boosted" }), login());

    const res = await retire();

    expect(res.retiredAccountIds).toEqual([]);
    expect(find("h1")).toMatchObject({ disconnectedAt: null, campaignId: "deal_boosted" });
    expect(find("login").campaignId).toBeNull();
  });

  it("a failed write rolls back its savepoint and does not throw", async () => {
    state.rows.push(row({ id: "h1", campaignId: "deal_a" }), login());
    state.failWrites = true;

    const res = await retire();

    expect(res.failed).toBe(true);
    expect(state.raw).toEqual([
      "SAVEPOINT retire_public_handle",
      "ROLLBACK TO SAVEPOINT retire_public_handle",
    ]);
  });

  it("wraps the writes in one savepoint", async () => {
    state.rows.push(row({ id: "h1" }), login());
    await retire();
    expect(state.raw).toEqual([
      "SAVEPOINT retire_public_handle",
      "RELEASE SAVEPOINT retire_public_handle",
    ]);
  });
});

describe("loginHandle", () => {
  it("reads Instagram and TikTok usernames as handles", () => {
    expect(loginHandle("INSTAGRAM", "@maya.ugc")).toBe("maya.ugc");
    expect(loginHandle("TIKTOK", "maya_ugc")).toBe("maya_ugc");
  });

  it("refuses a YouTube channel title and accepts only the @handle form", async () => {
    expect(loginHandle("YOUTUBE", "mayavlogs")).toBeNull();
    expect(loginHandle("YOUTUBE", "Maya Vlogs")).toBeNull();
    expect(loginHandle("YOUTUBE", "@mayavlogs")).toBe("mayavlogs");

    state.rows.push(row({ id: "yt", platform: "YOUTUBE", username: "mayavlogs" }), login({ platform: "YOUTUBE" }));
    expect((await retire({ platform: "YOUTUBE", username: "mayavlogs" })).retiredAccountIds).toEqual([]);
    expect((await retire({ platform: "YOUTUBE", username: "@mayavlogs" })).retiredAccountIds).toEqual(["yt"]);
  });

  it("returns null for platforms with no tracking-only rail and for empty names", () => {
    expect(loginHandle("FACEBOOK", "maya")).toBeNull();
    expect(loginHandle("INSTAGRAM", "")).toBeNull();
    expect(loginHandle("TIKTOK", null)).toBeNull();
  });
});

describe("retireMatchingPublicHandleAfterConnect", () => {
  it("opens no transaction when nothing matches", async () => {
    state.rows.push(login());
    const res = await retireMatchingPublicHandleAfterConnect({
      userId: "student",
      platform: "INSTAGRAM",
      username: "maya.ugc",
      loginAccountId: "login",
    });
    expect(res.retiredAccountIds).toEqual([]);
    expect(state.transactions).toBe(0);
  });

  it("retires inside one transaction when a handle row matches", async () => {
    state.rows.push(row({ id: "h1", campaignId: "deal_a" }), login());
    const res = await retireMatchingPublicHandleAfterConnect({
      userId: "student",
      platform: "INSTAGRAM",
      username: "maya.ugc",
      loginAccountId: "login",
    });
    expect(res).toMatchObject({ retiredAccountIds: ["h1"], movedCampaignId: "deal_a" });
    expect(state.transactions).toBe(1);
  });

  it("never throws, even when the database does", async () => {
    state.rows.push(row({ id: "h1" }), login());
    const spy = vi.spyOn(tx.connectedAccount, "findMany").mockRejectedValueOnce(new Error("db down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const res = await retireMatchingPublicHandleAfterConnect({
      userId: "student",
      platform: "INSTAGRAM",
      username: "maya.ugc",
      loginAccountId: "login",
    });

    expect(res.failed).toBe(true);
    expect(find("h1").disconnectedAt).toBeNull();
    spy.mockRestore();
    warn.mockRestore();
  });
});
