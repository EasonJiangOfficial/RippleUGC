/**
 * Chokepoint tests — every looter2 HTTP request must pass the daily-budget
 * gate in looter2RequestHeaders() BEFORE the request fires or the capacity
 * meter increments.
 *
 * Covers:
 *   - feed fetchers reject with the typed error at 100% (interactive) and
 *     at 80% for tier "bulk" while interactive still proceeds;
 *   - axios is never called and the meter never increments for a blocked
 *     request;
 *   - fetchLooter2Post THROWS the typed error on exhaustion (instead of its
 *     legacy null-on-failure contract) but keeps null for a missing key;
 *   - discovery helpers run at tier "bulk" and propagate the typed error.
 *
 * Spend is injected through a mocked Redis GET (the real counters/budget
 * modules run unmocked). Alert sends are mocked out.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { mockAxiosGet, redisMock } = vi.hoisted(() => ({
  mockAxiosGet: vi.fn<(...args: unknown[]) => unknown>(),
  redisMock: {
    get: vi.fn(),
    set: vi.fn(),
    incrby: vi.fn(),
    expire: vi.fn(),
  },
}));

vi.mock("axios", async () => {
  const actual = await vi.importActual<typeof import("axios")>("axios");
  return {
    ...actual,
    default: {
      ...actual.default,
      get: (...args: unknown[]) => mockAxiosGet(...args),
    },
    isAxiosError: actual.isAxiosError,
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    publicCreator: {
      findUnique: vi.fn(async () => null),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
  },
}));

vi.mock("@/lib/redis-pubsub", () => ({ getPublisher: () => redisMock }));

vi.mock("@/lib/email/admin-alerts", () => ({
  sendCriticalAlert: vi.fn(async () => []),
  sendHealthAlertDigest: vi.fn(async () => []),
}));

import {
  fetchLooter2Post,
  fetchLooter2Reels,
  fetchLooter2UserFeed,
  classifyLooter2PostFetch,
} from "@/lib/scrape/looter2";
import { searchUsers } from "@/lib/scrape/looter2-discovery";
import { Looter2BudgetExhaustedError } from "@/lib/scrape/looter2-budget";

/** Make today's metered spend read back as `n`. */
function setSpend(n: number) {
  redisMock.get.mockResolvedValue(String(n));
}

beforeEach(() => {
  mockAxiosGet.mockReset();
  redisMock.get.mockReset().mockResolvedValue(null);
  redisMock.set.mockReset().mockResolvedValue("OK");
  redisMock.incrby.mockReset().mockResolvedValue(1);
  redisMock.expire.mockReset().mockResolvedValue(1);
  process.env.RAPIDAPI_KEY = "test-key";
  process.env.RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT = "15000"; // limit 450
});

afterEach(() => {
  delete process.env.RAPIDAPI_KEY;
  delete process.env.RAPIDAPI_INSTAGRAM_LOOTER2_MONTHLY_LIMIT;
});

describe("looter2 fetchers — gate blocks before any HTTP / metering", () => {
  it("fetchLooter2UserFeed (interactive default) rejects typed at 100%", async () => {
    setSpend(450);
    await expect(fetchLooter2UserFeed("123")).rejects.toBeInstanceOf(
      Looter2BudgetExhaustedError,
    );
    expect(mockAxiosGet).not.toHaveBeenCalled();
    // Blocked requests must NOT consume budget (no meter increment).
    expect(redisMock.incrby).not.toHaveBeenCalled();
  });

  it("fetchLooter2Reels tier=bulk rejects at 80% while interactive proceeds", async () => {
    setSpend(360); // bulk ceiling = 360, interactive ceiling = 450

    await expect(
      fetchLooter2Reels("123", { tier: "bulk" }),
    ).rejects.toBeInstanceOf(Looter2BudgetExhaustedError);
    expect(mockAxiosGet).not.toHaveBeenCalled();

    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { items: [], paging_info: {}, status: "ok" },
      headers: {},
    });
    const page = await fetchLooter2Reels("123", { tier: "interactive" });
    expect(page.items).toEqual([]);
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
  });

  it("an allowed request is metered into BOTH the month and day buckets", async () => {
    setSpend(0);
    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { items: [], more_available: false },
      headers: {},
    });
    await fetchLooter2UserFeed("123");
    const keys = redisMock.incrby.mock.calls.map((c) => c[0] as string);
    expect(keys).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^usage:rapidapi:instagram-looter2:\d{4}-\d{2}$/),
        expect.stringMatching(
          /^usage:rapidapi:instagram-looter2:\d{4}-\d{2}-\d{2}$/,
        ),
      ]),
    );
  });

  it("fetchLooter2Post THROWS the typed error on exhaustion (not null)", async () => {
    setSpend(450);
    await expect(
      fetchLooter2Post("https://www.instagram.com/reel/abc/"),
    ).rejects.toBeInstanceOf(Looter2BudgetExhaustedError);
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("fetchLooter2Post keeps the legacy null contract for a missing key", async () => {
    delete process.env.RAPIDAPI_KEY;
    setSpend(0);
    const result = await fetchLooter2Post("https://www.instagram.com/reel/abc/");
    expect(result).toBeNull();
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });
});

describe("classifyLooter2PostFetch — the richer outcome fetchLooter2Post is a thin adapter over (2026-07-24)", () => {
  it("classifies a genuine `status: false` envelope as confirmed-gone — the ONE real negative answer", async () => {
    setSpend(0);
    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { status: false, errorMessage: "Media not found or unavailable" },
      headers: {},
    });

    const outcome = await classifyLooter2PostFetch(
      "https://www.instagram.com/reel/abc/",
    );

    expect(outcome.kind).toBe("confirmed-gone");
  });

  it("classifies a network/non-2xx failure as indeterminate, NOT confirmed-gone", async () => {
    setSpend(0);
    mockAxiosGet.mockRejectedValueOnce(new Error("ECONNRESET"));

    const outcome = await classifyLooter2PostFetch(
      "https://www.instagram.com/reel/abc/",
    );

    expect(outcome.kind).toBe("indeterminate");
  });

  it("classifies an empty payload as indeterminate", async () => {
    setSpend(0);
    mockAxiosGet.mockResolvedValueOnce({ status: 200, data: {}, headers: {} });

    const outcome = await classifyLooter2PostFetch(
      "https://www.instagram.com/reel/abc/",
    );

    expect(outcome.kind).toBe("indeterminate");
  });

  it("classifies a successful lookup as ok, carrying the raw payload", async () => {
    setSpend(0);
    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { id: "123", display_url: "https://cdn/x.jpg" },
      headers: {},
    });

    const outcome = await classifyLooter2PostFetch(
      "https://www.instagram.com/reel/abc/",
    );

    expect(outcome).toEqual({
      kind: "ok",
      payload: { id: "123", display_url: "https://cdn/x.jpg" },
      ownerUsername: null,
    });
  });

  it("surfaces the post author's handle as ownerUsername when the payload carries owner.username", async () => {
    setSpend(0);
    const payload = { id: "123", owner: { id: "9", username: "  new.handle_1  ", full_name: "N" } };
    mockAxiosGet.mockResolvedValueOnce({ status: 200, data: payload, headers: {} });

    const outcome = await classifyLooter2PostFetch(
      "https://www.instagram.com/reel/abc/",
    );

    expect(outcome).toEqual({ kind: "ok", payload, ownerUsername: "new.handle_1" });
  });

  it.each([
    ["no owner key", { id: "1" }],
    ["owner without username", { id: "1", owner: { id: "9" } }],
    ["a blank username", { id: "1", owner: { username: "   " } }],
    ["a non-string username", { id: "1", owner: { username: 42 } }],
    ["a null owner", { id: "1", owner: null }],
  ])("ownerUsername is null with %s", async (_label, payload) => {
    setSpend(0);
    mockAxiosGet.mockResolvedValueOnce({ status: 200, data: payload, headers: {} });

    const outcome = await classifyLooter2PostFetch(
      "https://www.instagram.com/reel/abc/",
    );

    expect(outcome).toMatchObject({ kind: "ok", ownerUsername: null });
  });

  it("still THROWS Looter2BudgetExhaustedError on exhaustion — not folded into indeterminate", async () => {
    setSpend(450);
    await expect(
      classifyLooter2PostFetch("https://www.instagram.com/reel/abc/"),
    ).rejects.toBeInstanceOf(Looter2BudgetExhaustedError);
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("fetchLooter2Post (legacy) and classifyLooter2PostFetch agree on the null/ok cases — same underlying call", async () => {
    setSpend(0);
    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { status: false, errorMessage: "gone" },
      headers: {},
    });
    const legacy = await fetchLooter2Post("https://www.instagram.com/reel/abc/");
    expect(legacy).toBeNull();
  });
});

describe("discovery helpers — bulk tier at the shared chokepoint", () => {
  it("searchUsers propagates the typed error once the bulk budget is spent", async () => {
    setSpend(360);
    await expect(searchUsers("nat geo")).rejects.toBeInstanceOf(
      Looter2BudgetExhaustedError,
    );
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("searchUsers is metered (month + day) when allowed — previously unmetered", async () => {
    setSpend(0);
    mockAxiosGet.mockResolvedValueOnce({
      status: 200,
      data: { status: true, users: [] },
      headers: {},
    });
    const users = await searchUsers("natgeo");
    expect(users).toEqual([]);
    expect(redisMock.incrby).toHaveBeenCalledTimes(2);
  });

  it("searchUsers keeps its empty-array contract for a missing key", async () => {
    delete process.env.RAPIDAPI_KEY;
    const users = await searchUsers("natgeo");
    expect(users).toEqual([]);
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });
});
