/**
 * GUARD: PER-BLOCK member visibility is enforced at the SERVER
 * (GET /api/community/[communityId]/members-view).
 *
 * Owner, 2026-08-08: *"also in the brand and community settings allow managers
 * to turn off or on what blocks students see"*.
 *
 * THE RULE THIS FILE EXISTS FOR: a hidden block's DATA must not be in the
 * payload. This surface already learned that lesson once — peer metrics are
 * "withheld at the SERVER, so peer metrics never reach the browser at all
 * rather than being hidden with CSS" — and a display:none block is a privacy
 * setting that leaks to anyone who opens devtools. So every assertion here is
 * about the SERIALIZED JSON, never about the DOM.
 *
 * These run the REAL aggregation against a mocked Prisma (same harness as the
 * sibling route.test.ts), so the withholding is exercised end to end.
 *
 * DERIVED, not hand-listed: the per-block cases loop over
 * `MEMBER_BLOCKS.filter(kind === "payload")` from lib/org/member-blocks.ts, so
 * a block added to that list with no server-side effect FAILS here rather than
 * shipping as a toggle that quietly does nothing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock the SESSION guard (caller identity comes from here, never the client) ─
const mockRequireSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: () => mockRequireSession(),
}));

const mockPrisma = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), findMany: vi.fn() },
  brandMembership: { findUnique: vi.fn(), findMany: vi.fn() },
  platformPost: { findMany: vi.fn() },
  connectedAccount: { findMany: vi.fn() },
  payment: { groupBy: vi.fn(), findMany: vi.fn(), aggregate: vi.fn() },
  campaign: { findMany: vi.fn(), findUnique: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockResolveActingUserId = vi.hoisted(() => vi.fn());
vi.mock("@/lib/community/acting-user", () => ({
  resolveActingUserId: (sessionUserId?: string) =>
    mockResolveActingUserId(sessionUserId),
}));

vi.mock("@/lib/resolve-image", () => ({
  resolveDisplayImage: (v: string | null) => Promise.resolve(v),
}));

import { GET } from "@/app/api/community/[communityId]/members-view/route";
import { NextRequest } from "next/server";
import {
  MEMBER_BLOCKS,
  ANALYTICS_MASTER_BLOCK_KEYS,
  resolveHiddenMemberBlocks,
  type MemberBlockKey,
} from "@/lib/org/member-blocks";

const COMMUNITY_ID = "community-1";
const VIEWER_ID = "viewer-creator";
const PEER_A = "peer-a";
const PEER_B = "peer-b";

/** Names/values that must vanish with the block that carries them. */
const PEER_NAMES = ["Alice", "Bob"];

function call() {
  return GET(
    new NextRequest(
      `http://localhost/api/community/${COMMUNITY_ID}/members-view`,
    ),
    { params: Promise.resolve({ communityId: COMMUNITY_ID }) },
  );
}

interface OrgOverrides {
  hiddenMemberBlocks?: string[];
  showMemberCommunityAnalytics?: boolean;
}

function seed(org: OrgOverrides = {}) {
  mockRequireSession.mockResolvedValue({
    session: { user: { id: VIEWER_ID } },
    userId: VIEWER_ID,
    error: null,
  });
  mockPrisma.user.findUnique.mockResolvedValue({
    id: COMMUNITY_ID,
    orgType: "COMMUNITY",
    brandName: "The Pod",
    name: "The Pod",
    ...org,
  });
  mockPrisma.brandMembership.findUnique.mockResolvedValue({ id: "m-viewer" });
  mockPrisma.brandMembership.findMany.mockResolvedValue([
    { creatorId: VIEWER_ID },
    { creatorId: PEER_A },
    { creatorId: PEER_B },
  ]);
  mockPrisma.user.findMany.mockResolvedValue([
    { id: VIEWER_ID, name: "Viewer", image: null },
    { id: PEER_A, name: "Alice", image: "https://img/a.jpg" },
    { id: PEER_B, name: "Bob", image: null },
  ]);
  mockPrisma.platformPost.findMany.mockResolvedValue([
    {
      id: "a1",
      platform: "INSTAGRAM",
      mediaUrl: "https://t/a1.jpg",
      caption: "A1",
      viewCount: 6000,
      likeCount: 600,
      commentCount: 100,
      postedAt: new Date("2026-01-01T00:00:00Z"),
      connectedAccount: { userId: PEER_A },
    },
    {
      id: "v1",
      platform: "INSTAGRAM",
      mediaUrl: null,
      caption: "V1",
      viewCount: 5000,
      likeCount: 100,
      commentCount: 50,
      postedAt: new Date("2026-01-05T00:00:00Z"),
      connectedAccount: { userId: VIEWER_ID },
    },
    {
      id: "b1",
      platform: "TIKTOK",
      mediaUrl: null,
      caption: "B1",
      viewCount: 1000,
      likeCount: 10,
      commentCount: 5,
      postedAt: new Date("2026-01-03T00:00:00Z"),
      connectedAccount: { userId: PEER_B },
    },
  ]);
  mockPrisma.connectedAccount.findMany.mockResolvedValue([
    { userId: PEER_A, followersCount: 50000 },
    { userId: VIEWER_ID, followersCount: 12000 },
    { userId: PEER_B, followersCount: 800 },
  ]);
}

type Payload = Record<string, unknown>;

async function payloadWith(org: OrgOverrides = {}): Promise<Payload> {
  seed(org);
  const res = await call();
  expect(res.status).toBe(200);
  return (await res.json()) as Payload;
}

/** Money key fragments that must NEVER appear, under ANY toggle combination. */
const MONEY_KEYS = [
  "earning",
  "pay",
  "payout",
  "amount",
  "revenue",
  "balance",
  "bonus",
  "money",
  "price",
];

function assertNoMoneyKeys(value: unknown, at = "$"): void {
  if (Array.isArray(value)) {
    value.forEach((v, i) => assertNoMoneyKeys(v, `${at}[${i}]`));
    return;
  }
  if (value && typeof value === "object") {
    for (const [key, v] of Object.entries(value as Payload)) {
      const lower = key.toLowerCase();
      for (const money of MONEY_KEYS) {
        expect(
          lower.includes(money),
          `money-shaped key "${key}" leaked at ${at}`,
        ).toBe(false);
      }
      assertNoMoneyKeys(v, `${at}.${key}`);
    }
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveActingUserId.mockImplementation(async (uid?: string) => ({
    actingUserId: uid ?? null,
    impersonating: false,
    error: null,
  }));
});

// ───────────────────── DEFAULT: nothing changes on deploy ──────────────────

describe("members-view blocks — the DEFAULT is today's behaviour", () => {
  it("a pristine org (no column, no flag) sends every block", async () => {
    const body = await payloadWith();
    const dashboard = body.dashboard as Payload;
    expect(dashboard).not.toBeNull();
    expect("hero" in dashboard).toBe(true);
    expect("trends" in dashboard).toBe(true);
    expect("content" in dashboard).toBe(true);
    expect((body.leaderboard as unknown[]).length).toBe(3);
    expect(body.viewerStats).not.toBeNull();
    expect(body.hiddenBlocks).toEqual([]);
    expect(body.totalViews).toBe(12000);
  });

  it("an EMPTY hiddenMemberBlocks array behaves identically", async () => {
    const body = await payloadWith({ hiddenMemberBlocks: [] });
    expect(body.hiddenBlocks).toEqual([]);
    expect(body.dashboard).not.toBeNull();
  });

  it("an UNKNOWN stored key is inert (allowlist)", async () => {
    const body = await payloadWith({ hiddenMemberBlocks: ["retiredBlock"] });
    expect(body.hiddenBlocks).toEqual([]);
    expect(body.dashboard).not.toBeNull();
    expect((body.leaderboard as unknown[]).length).toBe(3);
  });
});

// ─────────── THE RULE: a hidden block's DATA is not in the payload ─────────

describe("members-view blocks — hiding is SERVER-SIDE (payload, not CSS)", () => {
  it("hero OFF → no hero band AND the community totals are zeroed", async () => {
    const body = await payloadWith({ hiddenMemberBlocks: ["hero"] });
    const dashboard = body.dashboard as Payload;
    expect("hero" in dashboard).toBe(false);
    // The fallback numbers the client would render instead are gone too —
    // otherwise hiding the card would still ship the figures it displays.
    expect(body.totalVideos).toBe(0);
    expect(body.totalViews).toBe(0);
    // Everything else survives: this is a PER-BLOCK toggle, not the old
    // all-or-nothing switch.
    expect("trends" in dashboard).toBe(true);
    expect((body.leaderboard as unknown[]).length).toBe(3);
  });

  it("trends OFF → no trends band anywhere in the JSON", async () => {
    const body = await payloadWith({ hiddenMemberBlocks: ["trends"] });
    const dashboard = body.dashboard as Payload;
    expect("trends" in dashboard).toBe(false);
    expect(JSON.stringify(dashboard).includes("viewsByPlatform")).toBe(false);
    expect(JSON.stringify(dashboard).includes("cadence")).toBe(false);
    expect("hero" in dashboard).toBe(true);
  });

  it("content OFF → no platform-mix band anywhere in the JSON", async () => {
    const body = await payloadWith({ hiddenMemberBlocks: ["content"] });
    const dashboard = body.dashboard as Payload;
    expect("content" in dashboard).toBe(false);
    expect(JSON.stringify(dashboard).includes("viewDistribution")).toBe(false);
    expect("hero" in dashboard).toBe(true);
  });

  it("leaderboard OFF → NO peer name, image or view count crosses the wire", async () => {
    const body = await payloadWith({ hiddenMemberBlocks: ["leaderboard"] });
    expect(body.leaderboard).toEqual([]);
    const serialized = JSON.stringify(body);
    for (const name of PEER_NAMES) {
      expect(serialized.includes(name), `peer "${name}" leaked`).toBe(false);
    }
    expect(serialized.includes(PEER_A)).toBe(false);
    expect(serialized.includes(PEER_B)).toBe(false);
    // The member's OWN standing is never hidden by a block toggle.
    expect(body.viewerRank).toBe(2);
    expect(body.totalMembers).toBe(3);
  });

  it("ownStats OFF → the viewer's own metrics are withheld, their RANK is not", async () => {
    const body = await payloadWith({ hiddenMemberBlocks: ["ownStats"] });
    expect(body.viewerStats).toBeNull();
    const serialized = JSON.stringify(body);
    // The rich metrics that only lived on the viewer row.
    expect(serialized.includes("postsPerWeek")).toBe(false);
    expect(serialized.includes("followers")).toBe(false);
    expect(serialized.includes("engagementRate")).toBe(false);
    expect(body.viewerRank).toBe(2);
  });

  it("EVERY analytics block OFF → dashboard:null (the builder never runs)", async () => {
    const body = await payloadWith({
      hiddenMemberBlocks: [...ANALYTICS_MASTER_BLOCK_KEYS],
    });
    expect(body.dashboard).toBeNull();
    expect(body.leaderboard).toEqual([]);
    expect(body.viewerStats).toBeNull();
    expect(body.totalVideos).toBe(0);
    expect(body.totalViews).toBe(0);
    expect(body.totalMembers).toBe(3);
    expect(body.viewerRank).toBe(2);
  });

  it("the response reports the resolved hidden KEYS, sorted, and no data", async () => {
    const body = await payloadWith({
      hiddenMemberBlocks: ["trends", "hero", "nope"],
    });
    expect(body.hiddenBlocks).toEqual(
      [
        ...resolveHiddenMemberBlocks({
          hiddenMemberBlocks: ["trends", "hero"],
        }),
      ].sort(),
    );
  });
});

// ── DERIVED: every payload block in the shared list must actually DO something.
describe("members-view blocks — no block in the shared list is a dead toggle", () => {
  const payloadBlocks = MEMBER_BLOCKS.filter((b) => b.kind === "payload");

  it("the derived case list is non-empty (this guard can fail)", () => {
    expect(payloadBlocks.length).toBeGreaterThan(0);
  });

  for (const block of payloadBlocks) {
    it(`hiding "${block.key}" CHANGES the serialized payload`, async () => {
      const shown = JSON.stringify(await payloadWith());
      const hiddenBody = await payloadWith({ hiddenMemberBlocks: [block.key] });
      expect(hiddenBody.hiddenBlocks).toContain(block.key);
      if (block.parent) {
        expect(hiddenBody.hiddenBlocks).toEqual([block.key]);
      }
      expect(
        JSON.stringify(hiddenBody) === shown,
        `block "${block.key}" is offered in the settings UI but withholds nothing`,
      ).toBe(false);
    });

    it(`hiding "${block.key}" never leaks money`, async () => {
      const body = await payloadWith({ hiddenMemberBlocks: [block.key] });
      assertNoMoneyKeys(body);
    });
  }
});

// ────────────── LEGACY COARSE FLAG: subsumed, behaviour unchanged ──────────
// The pre-existing `showMemberCommunityAnalytics` is the MASTER for the five
// analytics blocks. A community that already has it set must behave EXACTLY as
// it does today, and the per-block list must not be able to undo it.
describe("members-view blocks — showMemberCommunityAnalytics is the MASTER", () => {
  it("flag FALSE alone reproduces the pre-existing hidden response", async () => {
    const body = await payloadWith({ showMemberCommunityAnalytics: false });
    expect(body.dashboard).toBeNull();
    expect(body.leaderboard).toEqual([]);
    expect(body.viewerStats).toBeNull();
    expect(body.totalVideos).toBe(0);
    expect(body.totalViews).toBe(0);
    expect(body.totalMembers).toBe(3);
    expect(body.viewerRank).toBe(2);
    expect(body.communityAnalyticsHidden).toBe(true);
  });

  it("flag FALSE resolves to EXACTLY the analytics block keys", async () => {
    const body = await payloadWith({ showMemberCommunityAnalytics: false });
    expect(body.hiddenBlocks).toEqual([...ANALYTICS_MASTER_BLOCK_KEYS].sort());
  });

  it("the per-block list can NEVER un-hide what the master hid", async () => {
    // Per-block list says "hide nothing"; the master still wins.
    const body = await payloadWith({
      hiddenMemberBlocks: [],
      showMemberCommunityAnalytics: false,
    });
    expect(body.dashboard).toBeNull();
    expect(body.leaderboard).toEqual([]);
    expect(body.viewerStats).toBeNull();
  });

  it("the master ON leaves the per-block list fully in charge", async () => {
    const body = await payloadWith({
      hiddenMemberBlocks: ["leaderboard"],
      showMemberCommunityAnalytics: true,
    });
    expect(body.communityAnalyticsHidden).toBe(false);
    expect(body.leaderboard).toEqual([]);
    expect(body.dashboard).not.toBeNull();
  });

  it("the master and the per-block list UNION (course survives the master)", async () => {
    const body = await payloadWith({
      hiddenMemberBlocks: ["course"],
      showMemberCommunityAnalytics: false,
    });
    const hidden = body.hiddenBlocks as MemberBlockKey[];
    expect(hidden).toContain("course");
    for (const key of ANALYTICS_MASTER_BLOCK_KEYS) {
      expect(hidden).toContain(key);
    }
  });
});

// ─────────────────── The block gate never widens ACCESS ────────────────────
describe("members-view blocks — the membership guard still runs first", () => {
  it("a non-member is 403 no matter what is hidden", async () => {
    seed({ hiddenMemberBlocks: [] });
    mockPrisma.brandMembership.findUnique.mockResolvedValue(null);
    const res = await call();
    expect(res.status).toBe(403);
  });
});
