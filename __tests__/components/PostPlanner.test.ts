/**
 * Tests for pure logic extracted from components/posts/PostPlanner.tsx.
 *
 * The PostPlanner renders a 7-day grid of campaign slots. These tests cover:
 *   - dayLabel()     — human-readable date label (Today / Tomorrow / weekday)
 *   - generateDays() — always produces exactly 7 ISO date strings starting today
 *   - filterActiveCampaigns() — keeps only campaigns with dailyVideos > 0
 *   - buildPostIndex()  — maps "YYYY-MM-DD::campaignId" → Post[]
 *   - getSlots()     — fills N slots per campaign per day from the index
 *
 * No DOM / React rendering is required. All logic is in pure functions
 * extracted directly from the component source.
 */
import { describe, it, expect, vi, afterEach } from "vitest";

// ─── Types (mirrors component) ───────────────────────────────────────────────

interface CampaignAccount {
  id: string;
  platform: string;
  username: string;
  tokenExpiresAt: string | null;
}

interface Campaign {
  id: string;
  name: string;
  color: string | null;
  dailyVideos: number;
  defaultHashtags?: string | null;
  connectedAccounts: CampaignAccount[];
}

interface Post {
  id: string;
  status: string;
  description: string | null;
  scheduledAt: string;
  campaignId: string | null;
}

// ─── Extracted logic (mirrors components/posts/PostPlanner.tsx) ──────────────

function dayLabel(dateStr: string, nowOverride?: Date): string {
  const now = nowOverride ?? new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  const todayKey = fmt(now);
  const tomorrowDate = new Date(now);
  tomorrowDate.setDate(tomorrowDate.getDate() + 1);
  const tomorrowKey = fmt(tomorrowDate);

  // Parse the input as a local date so timezone doesn't shift the day
  const [year, month, day] = dateStr.split("-").map(Number);
  const d = new Date(year, month - 1, day);
  const key = dateStr.slice(0, 10); // YYYY-MM-DD portion

  const MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  const monthName = MONTHS[d.getMonth()];
  const dayNum = d.getDate();

  if (key === todayKey) return `Today, ${monthName} ${dayNum}`;
  if (key === tomorrowKey) return `Tomorrow, ${monthName} ${dayNum}`;
  return `${DAYS[d.getDay()]}, ${monthName} ${dayNum}`;
}

function generateDays(nowOverride?: Date): string[] {
  const now = nowOverride ?? new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const result: string[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() + i);
    result.push(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  }
  return result;
}

function filterActiveCampaigns(campaigns: Campaign[]): Campaign[] {
  return campaigns.filter((c) => c.dailyVideos > 0);
}

function buildPostIndex(posts: Post[], nowOverride?: Date): Map<string, Post[]> {
  const now = nowOverride ?? new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfRange = new Date(startOfToday);
  endOfRange.setDate(endOfRange.getDate() + 7);

  const index = new Map<string, Post[]>();
  for (const post of posts) {
    const postDay = new Date(post.scheduledAt);
    if (postDay < startOfToday || postDay >= endOfRange) continue;

    const dateKey = `${postDay.getFullYear()}-${pad(postDay.getMonth() + 1)}-${pad(postDay.getDate())}`;
    const key = `${dateKey}::${post.campaignId ?? ""}`;
    const existing = index.get(key) ?? [];
    index.set(key, [...existing, post]);
  }
  return index;
}

function getSlots(
  date: string,
  campaign: Campaign,
  postIndex: Map<string, Post[]>
): Array<{ post: Post | null }> {
  const key = `${date}::${campaign.id}`;
  const dayPosts = postIndex.get(key) ?? [];
  const totalSlots = campaign.dailyVideos;
  const slots: Array<{ post: Post | null }> = [];
  for (let i = 0; i < totalSlots; i++) {
    slots.push({ post: i < dayPosts.length ? dayPosts[i] : null });
  }
  return slots;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeAccount(overrides: Partial<CampaignAccount> = {}): CampaignAccount {
  return {
    id: "acc-1",
    platform: "INSTAGRAM",
    username: "testuser",
    tokenExpiresAt: null,
    ...overrides,
  };
}

function makeCampaign(overrides: Partial<Campaign> = {}): Campaign {
  return {
    id: "camp-1",
    name: "Test Campaign",
    color: "#ff0000",
    dailyVideos: 2,
    connectedAccounts: [makeAccount()],
    ...overrides,
  };
}

function makePost(overrides: Partial<Post> = {}): Post {
  return {
    id: "post-1",
    status: "SCHEDULED",
    description: "A test post",
    scheduledAt: new Date().toISOString(),
    campaignId: "camp-1",
    ...overrides,
  };
}

// Fixed "today" used throughout tests to avoid clock drift
const TODAY = new Date("2025-06-15T12:00:00.000Z");
// UTC offset correction: ensure local date matches YYYY-MM-DD we expect
// Use a fixed local date to avoid TZ issues in CI
const LOCAL_TODAY = "2025-06-15";

// ─── dayLabel ────────────────────────────────────────────────────────────────

describe("dayLabel()", () => {
  it("labels today's date as 'Today, ...'", () => {
    const now = new Date(2025, 5, 15); // June 15 2025 (local)
    const label = dayLabel("2025-06-15", now);
    expect(label).toMatch(/^Today,/);
    expect(label).toContain("June 15");
  });

  it("labels tomorrow's date as 'Tomorrow, ...'", () => {
    const now = new Date(2025, 5, 15);
    const label = dayLabel("2025-06-16", now);
    expect(label).toMatch(/^Tomorrow,/);
    expect(label).toContain("June 16");
  });

  it("labels a date 2+ days out with the weekday name", () => {
    const now = new Date(2025, 5, 15); // Sunday June 15
    const label = dayLabel("2025-06-17", now); // Tuesday June 17
    expect(label).toMatch(/^Tuesday,/);
    expect(label).toContain("June 17");
  });

  it("labels a date far in the future with full weekday", () => {
    const now = new Date(2025, 5, 15);
    const label = dayLabel("2025-06-20", now); // Friday June 20
    expect(label).toMatch(/^Friday,/);
  });

  it("does not label a future date as Today or Tomorrow", () => {
    const now = new Date(2025, 5, 15);
    const label = dayLabel("2025-06-18", now);
    expect(label).not.toMatch(/^Today/);
    expect(label).not.toMatch(/^Tomorrow/);
  });

  it("includes the month name and day number", () => {
    const now = new Date(2025, 0, 1); // Jan 1
    const label = dayLabel("2025-01-01", now);
    expect(label).toContain("January 1");
  });
});

// ─── generateDays ────────────────────────────────────────────────────────────

describe("generateDays()", () => {
  it("returns exactly 7 day strings", () => {
    const days = generateDays(new Date(2025, 5, 15));
    expect(days).toHaveLength(7);
  });

  it("first element is today in YYYY-MM-DD format", () => {
    const now = new Date(2025, 5, 15); // local June 15
    const days = generateDays(now);
    expect(days[0]).toBe("2025-06-15");
  });

  it("last element is 6 days from today", () => {
    const now = new Date(2025, 5, 15);
    const days = generateDays(now);
    expect(days[6]).toBe("2025-06-21");
  });

  it("each consecutive day increments by exactly one day", () => {
    const days = generateDays(new Date(2025, 5, 15));
    for (let i = 1; i < days.length; i++) {
      const prev = new Date(days[i - 1]);
      const curr = new Date(days[i]);
      const diffMs = curr.getTime() - prev.getTime();
      expect(diffMs).toBe(24 * 60 * 60 * 1000);
    }
  });

  it("all entries are valid ISO date strings (YYYY-MM-DD)", () => {
    const days = generateDays(new Date(2025, 5, 15));
    for (const day of days) {
      expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("handles month roll-over correctly", () => {
    const now = new Date(2025, 11, 29); // Dec 29
    const days = generateDays(now);
    expect(days[0]).toBe("2025-12-29");
    expect(days[3]).toBe("2026-01-01"); // Jan 1 next year
  });
});

// ─── filterActiveCampaigns ───────────────────────────────────────────────────

describe("filterActiveCampaigns()", () => {
  it("returns campaigns with dailyVideos > 0", () => {
    const campaigns = [
      makeCampaign({ id: "c1", dailyVideos: 1 }),
      makeCampaign({ id: "c2", dailyVideos: 5 }),
    ];
    expect(filterActiveCampaigns(campaigns)).toHaveLength(2);
  });

  it("excludes campaigns with dailyVideos === 0", () => {
    const campaigns = [
      makeCampaign({ id: "c1", dailyVideos: 0 }),
      makeCampaign({ id: "c2", dailyVideos: 3 }),
    ];
    const result = filterActiveCampaigns(campaigns);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("c2");
  });

  it("returns empty array when all campaigns have dailyVideos === 0", () => {
    const campaigns = [
      makeCampaign({ id: "c1", dailyVideos: 0 }),
      makeCampaign({ id: "c2", dailyVideos: 0 }),
    ];
    expect(filterActiveCampaigns(campaigns)).toHaveLength(0);
  });

  it("returns empty array for empty input", () => {
    expect(filterActiveCampaigns([])).toHaveLength(0);
  });

  it("excludes campaigns with negative dailyVideos", () => {
    const campaigns = [makeCampaign({ dailyVideos: -1 })];
    // -1 > 0 is false → filtered out
    expect(filterActiveCampaigns(campaigns)).toHaveLength(0);
  });

  it("preserves ordering of active campaigns", () => {
    const campaigns = [
      makeCampaign({ id: "c1", dailyVideos: 1 }),
      makeCampaign({ id: "c2", dailyVideos: 0 }),
      makeCampaign({ id: "c3", dailyVideos: 2 }),
    ];
    const result = filterActiveCampaigns(campaigns);
    expect(result.map((c) => c.id)).toEqual(["c1", "c3"]);
  });
});

// ─── buildPostIndex ──────────────────────────────────────────────────────────

describe("buildPostIndex()", () => {
  it("indexes a post by YYYY-MM-DD::campaignId key", () => {
    const now = new Date(2025, 5, 15, 0, 0, 0); // June 15 local
    const post = makePost({
      id: "p1",
      scheduledAt: new Date(2025, 5, 15, 10, 0, 0).toISOString(),
      campaignId: "camp-1",
    });
    const index = buildPostIndex([post], now);
    expect(index.has("2025-06-15::camp-1")).toBe(true);
    expect(index.get("2025-06-15::camp-1")).toHaveLength(1);
  });

  it("returns empty map when posts list is empty", () => {
    const index = buildPostIndex([], new Date(2025, 5, 15));
    expect(index.size).toBe(0);
  });

  it("excludes posts before today", () => {
    const now = new Date(2025, 5, 15, 0, 0, 0);
    const post = makePost({
      scheduledAt: new Date(2025, 5, 14, 23, 59, 59).toISOString(), // yesterday
    });
    const index = buildPostIndex([post], now);
    expect(index.size).toBe(0);
  });

  it("excludes posts 7+ days in the future", () => {
    const now = new Date(2025, 5, 15, 0, 0, 0);
    const post = makePost({
      scheduledAt: new Date(2025, 5, 22, 0, 0, 0).toISOString(), // day 7 = outside window
    });
    const index = buildPostIndex([post], now);
    expect(index.size).toBe(0);
  });

  it("includes posts at the start of today", () => {
    const now = new Date(2025, 5, 15, 0, 0, 0);
    const post = makePost({
      scheduledAt: new Date(2025, 5, 15, 0, 0, 0).toISOString(),
    });
    const index = buildPostIndex([post], now);
    expect(index.size).toBe(1);
  });

  it("includes posts at the last moment of day 6 (day 7 boundary exclusive)", () => {
    const now = new Date(2025, 5, 15, 0, 0, 0);
    const post = makePost({
      scheduledAt: new Date(2025, 5, 21, 23, 59, 59).toISOString(), // 6 days later
    });
    const index = buildPostIndex([post], now);
    expect(index.size).toBe(1);
  });

  it("groups multiple posts on the same day and campaign under one key", () => {
    const now = new Date(2025, 5, 15, 0, 0, 0);
    const p1 = makePost({ id: "p1", scheduledAt: new Date(2025, 5, 15, 9, 0, 0).toISOString() });
    const p2 = makePost({ id: "p2", scheduledAt: new Date(2025, 5, 15, 18, 0, 0).toISOString() });
    const index = buildPostIndex([p1, p2], now);
    expect(index.get("2025-06-15::camp-1")).toHaveLength(2);
  });

  it("uses '' as the key segment when campaignId is null", () => {
    const now = new Date(2025, 5, 15, 0, 0, 0);
    const post = makePost({
      campaignId: null,
      scheduledAt: new Date(2025, 5, 15, 10, 0, 0).toISOString(),
    });
    const index = buildPostIndex([post], now);
    expect(index.has("2025-06-15::")).toBe(true);
  });

  it("keeps posts for different campaigns under separate keys on the same day", () => {
    const now = new Date(2025, 5, 15, 0, 0, 0);
    const p1 = makePost({ id: "p1", campaignId: "c1", scheduledAt: new Date(2025, 5, 15, 9, 0, 0).toISOString() });
    const p2 = makePost({ id: "p2", campaignId: "c2", scheduledAt: new Date(2025, 5, 15, 9, 0, 0).toISOString() });
    const index = buildPostIndex([p1, p2], now);
    expect(index.has("2025-06-15::c1")).toBe(true);
    expect(index.has("2025-06-15::c2")).toBe(true);
  });
});

// ─── getSlots ────────────────────────────────────────────────────────────────

describe("getSlots()", () => {
  const campaign = makeCampaign({ id: "camp-1", dailyVideos: 3 });

  it("returns N slots equal to campaign.dailyVideos", () => {
    const index = new Map<string, Post[]>();
    const slots = getSlots("2025-06-15", campaign, index);
    expect(slots).toHaveLength(3);
  });

  it("fills slots with existing posts first", () => {
    const post1 = makePost({ id: "p1" });
    const post2 = makePost({ id: "p2" });
    const index = new Map([["2025-06-15::camp-1", [post1, post2]]]);
    const slots = getSlots("2025-06-15", campaign, index);
    expect(slots[0].post?.id).toBe("p1");
    expect(slots[1].post?.id).toBe("p2");
  });

  it("fills remaining slots with null (empty) when fewer posts than dailyVideos", () => {
    const post1 = makePost({ id: "p1" });
    const index = new Map([["2025-06-15::camp-1", [post1]]]);
    const slots = getSlots("2025-06-15", campaign, index);
    expect(slots[0].post).not.toBeNull();
    expect(slots[1].post).toBeNull();
    expect(slots[2].post).toBeNull();
  });

  it("all slots are null when no posts exist for that day+campaign", () => {
    const index = new Map<string, Post[]>();
    const slots = getSlots("2025-06-15", campaign, index);
    expect(slots.every((s) => s.post === null)).toBe(true);
  });

  it("returns 0 slots when dailyVideos is 0", () => {
    const zeroCampaign = makeCampaign({ dailyVideos: 0 });
    const index = new Map<string, Post[]>();
    const slots = getSlots("2025-06-15", zeroCampaign, index);
    expect(slots).toHaveLength(0);
  });

  it("does not include more posts than dailyVideos even if index has more", () => {
    // 3-slot campaign but 5 posts in the index
    const posts = [1, 2, 3, 4, 5].map((n) => makePost({ id: `p${n}` }));
    const index = new Map([["2025-06-15::camp-1", posts]]);
    const slots = getSlots("2025-06-15", campaign, index);
    expect(slots).toHaveLength(3);
    expect(slots[0].post?.id).toBe("p1");
    expect(slots[2].post?.id).toBe("p3");
  });

  it("returns empty array for different date (no posts for that key)", () => {
    const post = makePost({ id: "p1", scheduledAt: "2025-06-15T10:00:00Z" });
    const index = new Map([["2025-06-15::camp-1", [post]]]);
    // Ask for a different date — key won't match
    const slots = getSlots("2025-06-16", campaign, index);
    expect(slots.every((s) => s.post === null)).toBe(true);
  });
});
