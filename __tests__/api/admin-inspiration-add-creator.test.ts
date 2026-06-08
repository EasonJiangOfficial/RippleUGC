/**
 * Tests for PUT /api/admin/inspiration (the "add a public creator" endpoint).
 *
 * Verifies:
 *   - URL-based creates and handle+platform creates both work
 *   - Backwards-compatible `{ platform, username }` payloads still work
 *   - Invalid URLs return 400
 *   - Missing auth returns 401/403
 *   - The scrape queue is always enqueued for IG/TikTok
 *   - YouTube short-circuits: row saved, no enqueue, scrapeError set
 *     (codex-review-P1-v3)
 *   - Re-adding an existing creator surfaces `alreadyExisted: true`
 *   - When the scrape queue rejects, the row is preserved and a 502 is
 *     surfaced with a scrapeError set on the row (codex-review-P1).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

// ─── Auth mock ──────────────────────────────────────────────────────────────
const adminAuthMock = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
}));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...args: unknown[]) => adminAuthMock.requireAdmin(...args),
}));

// ─── Site settings (used by POST bulk refresh — unused here but route imports) ──
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: vi.fn(async () => ({ inspirationMaxScrapePerRun: 50 })),
}));

// ─── Queue mock ──────────────────────────────────────────────────────────────
const scrapeQueueAdd = vi.hoisted(() => vi.fn(async () => ({ id: "job-1" })));
vi.mock("@/lib/queue", () => ({
  scrapeQueue: { add: scrapeQueueAdd },
}));

// ─── Prisma mock ────────────────────────────────────────────────────────────
const store = vi.hoisted(() => ({
  creators: new Map<string, {
    id: string;
    platform: "INSTAGRAM" | "TIKTOK" | "YOUTUBE";
    username: string;
    displayName: string | null;
    followerCount: number | null;
    isPopular: boolean;
    popularNicheId: string | null;
    popularRank: number;
    lastScrapedAt: Date | null;
    scrapeError: string | null;
    videos: number;
  }>(),
  niches: new Map<string, { id: string; name: string }>(),
  seq: 0,
}));

const keyOf = (p: string, u: string) => `${p}::${u}`;

vi.mock("@/lib/prisma", () => {
  const findUniqueByPlatformUsername = (where: {
    platform_username: { platform: string; username: string };
  }) => {
    const k = keyOf(
      where.platform_username.platform,
      where.platform_username.username,
    );
    for (const c of store.creators.values()) {
      if (keyOf(c.platform, c.username) === k) return c;
    }
    return null;
  };

  const buildSelect = (c: any) => ({
    id: c.id,
    platform: c.platform,
    username: c.username,
    displayName: c.displayName,
    followerCount: c.followerCount,
    isPopular: c.isPopular,
    popularNicheId: c.popularNicheId,
    popularRank: c.popularRank,
    lastScrapedAt: c.lastScrapedAt,
    scrapeError: c.scrapeError,
    _count: { videos: c.videos },
  });

  return {
    prisma: {
      publicCreator: {
        findUnique: vi.fn(async ({ where, select }: any) => {
          let row;
          if (where.platform_username) {
            row = findUniqueByPlatformUsername(where);
          } else if (where.id) {
            row = store.creators.get(where.id) ?? null;
          }
          if (!row) return null;
          if (!select) return row;
          if (select._count) return buildSelect(row);
          // Build a partial response based on the select shape.
          const out: any = {};
          for (const k of Object.keys(select)) {
            if (select[k]) out[k] = (row as any)[k];
          }
          return out;
        }),
        upsert: vi.fn(async ({ where, create, update, select }: any) => {
          const existing = findUniqueByPlatformUsername(where);
          let row: any;
          if (existing) {
            Object.assign(existing, update);
            row = existing;
          } else {
            row = {
              id: `pc-${++store.seq}`,
              platform: create.platform,
              username: create.username,
              displayName: null,
              followerCount: null,
              isPopular: create.isPopular ?? false,
              popularNicheId: create.popularNicheId ?? null,
              popularRank: create.popularRank ?? 0,
              lastScrapedAt: null,
              scrapeError: null,
              videos: 0,
            };
            store.creators.set(row.id, row);
          }
          if (select && select._count) return buildSelect(row);
          return row;
        }),
        update: vi.fn(async ({ where, data }: any) => {
          const row = store.creators.get(where.id);
          if (!row) throw new Error("not found");
          Object.assign(row, data);
          return row;
        }),
      },
      niche: {
        findUnique: vi.fn(async ({ where }: any) => {
          return store.niches.get(where.id) ?? null;
        }),
      },
    },
  };
});

// Import AFTER mocks so the route module picks them up.
import { PUT } from "@/app/api/admin/inspiration/route";

beforeEach(() => {
  store.creators.clear();
  store.niches.clear();
  store.seq = 0;
  scrapeQueueAdd.mockReset();
  scrapeQueueAdd.mockResolvedValue({ id: "job-1" });
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: "u-admin",
    error: null,
  });
});

function makeReq(body: unknown) {
  return new NextRequest("http://localhost/api/admin/inspiration", {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

describe("PUT /api/admin/inspiration — add creator by URL or handle", () => {
  it("requires admin auth (forwards the error returned by requireAdmin)", async () => {
    const forbidden = new Response(JSON.stringify({ error: "Forbidden" }), {
      status: 403,
    });
    adminAuthMock.requireAdmin.mockResolvedValueOnce({
      userId: null,
      error: forbidden,
    });
    const res = await PUT(makeReq({ url: "https://www.instagram.com/x/" }));
    expect(res.status).toBe(403);
    expect(scrapeQueueAdd).not.toHaveBeenCalled();
  });

  it("creates a PublicCreator from an Instagram profile URL and enqueues a scrape", async () => {
    const res = await PUT(
      makeReq({ url: "https://www.instagram.com/babblershii/" }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creator).toMatchObject({
      platform: "INSTAGRAM",
      username: "babblershii",
      videoCount: 0,
    });
    expect(body.alreadyExisted).toBe(false);
    expect(body.queued).toBe(true);
    expect(scrapeQueueAdd).toHaveBeenCalledTimes(1);
    expect(scrapeQueueAdd).toHaveBeenCalledWith(
      expect.stringMatching(/^admin-add-/),
      { creatorId: body.creator.id },
      expect.objectContaining({ jobId: expect.stringMatching(/^admin-add-/) }),
    );
  });

  it("creates from a TikTok @handle + platform", async () => {
    const res = await PUT(
      makeReq({ handle: "@khaby.lame", platform: "TIKTOK" }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creator).toMatchObject({
      platform: "TIKTOK",
      username: "khaby.lame",
    });
    expect(scrapeQueueAdd).toHaveBeenCalledTimes(1);
  });

  it("accepts legacy { platform, username } payloads (backwards-compat)", async () => {
    const res = await PUT(
      makeReq({ platform: "INSTAGRAM", username: "babblershii" }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creator.username).toBe("babblershii");
    expect(body.creator.platform).toBe("INSTAGRAM");
  });

  it("returns 400 when an invalid URL is posted", async () => {
    const res = await PUT(
      makeReq({ url: "https://twitter.com/jack" }),
    );
    expect(res.status).toBe(400);
    expect(scrapeQueueAdd).not.toHaveBeenCalled();
  });

  it("returns 400 when neither url nor handle is provided", async () => {
    const res = await PUT(makeReq({ platform: "INSTAGRAM" }));
    expect(res.status).toBe(400);
    expect(scrapeQueueAdd).not.toHaveBeenCalled();
  });

  it("returns 400 when handle is provided but platform is missing", async () => {
    const res = await PUT(makeReq({ handle: "babblershii" }));
    expect(res.status).toBe(400);
  });

  it("returns 404 when popularNicheId references a non-existent niche", async () => {
    const res = await PUT(
      makeReq({
        url: "https://www.instagram.com/babblershii/",
        markPopular: true,
        popularNicheId: "missing-niche-id",
      }),
    );
    expect(res.status).toBe(404);
  });

  it("marks creator popular when markPopular + a valid niche is supplied", async () => {
    store.niches.set("fitness-niche", { id: "fitness-niche", name: "Fitness" });
    const res = await PUT(
      makeReq({
        handle: "babblershii",
        platform: "INSTAGRAM",
        markPopular: true,
        popularNicheId: "fitness-niche",
        popularRank: 5,
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creator).toMatchObject({
      isPopular: true,
      popularNicheId: "fitness-niche",
      popularRank: 5,
    });
  });

  it("returns alreadyExisted=true when re-adding a creator", async () => {
    await PUT(makeReq({ url: "https://instagram.com/babblershii" }));
    scrapeQueueAdd.mockClear();
    const res = await PUT(
      makeReq({ handle: "@babblershii", platform: "INSTAGRAM" }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.alreadyExisted).toBe(true);
    expect(scrapeQueueAdd).toHaveBeenCalledTimes(1);
  });

  it("returns 400 on invalid JSON body", async () => {
    const req = new NextRequest("http://localhost/api/admin/inspiration", {
      method: "PUT",
      body: "{not json",
      headers: { "Content-Type": "application/json" },
    });
    const res = await PUT(req);
    expect(res.status).toBe(400);
  });

  // codex-review-P1: scrape queue failure handling
  it("returns 502 and marks scrapeError when the queue rejects", async () => {
    scrapeQueueAdd.mockRejectedValueOnce(new Error("Redis unavailable"));
    const res = await PUT(
      makeReq({ url: "https://instagram.com/babblershii" }),
    );
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.queued).toBe(false);
    expect(body.error).toMatch(/Redis unavailable/);
    expect(store.creators.size).toBe(1);
    const row = [...store.creators.values()][0]!;
    expect(row.scrapeError).toMatch(/Redis unavailable/);
  });

  // codex-review-P1: rejects bogus IG reserved paths like /accounts/login
  it("rejects an IG /accounts/login URL", async () => {
    const res = await PUT(
      makeReq({ url: "https://www.instagram.com/accounts/login/" }),
    );
    expect(res.status).toBe(400);
    expect(scrapeQueueAdd).not.toHaveBeenCalled();
    expect(store.creators.size).toBe(0);
  });

  // codex-review-P1: rejects youtu.be shortlinks
  it("rejects youtu.be shortlink URLs", async () => {
    const res = await PUT(makeReq({ url: "https://youtu.be/@mkbhd" }));
    expect(res.status).toBe(400);
    expect(scrapeQueueAdd).not.toHaveBeenCalled();
  });

  // YouTube creators are saved but NOT enqueued (per-account scraping is not
  // implemented for YouTube). We no longer write a scrapeError — that field
  // renders as a red error on the creator card, and a not-scraped-by-design
  // YouTube row is not an error. The `note` carries the admin context instead.
  it("YouTube creators are saved without a scrapeError and are never enqueued", async () => {
    const res = await PUT(makeReq({ url: "https://youtube.com/@mkbhd" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creator).toMatchObject({
      platform: "YOUTUBE",
      username: "mkbhd",
    });
    expect(body.queued).toBe(false);
    // No red error surfaced for a YouTube row.
    expect(body.creator.scrapeError ?? null).toBeNull();
    // Informational note still returned for admin context.
    expect(body.note).toMatch(/YouTube scraping is not yet/);
    // The TikTok/IG scrape queue must NEVER be called for a YouTube row —
    // otherwise the worker would fall through to scrapeTikTokInspiration().
    expect(scrapeQueueAdd).not.toHaveBeenCalled();
    // Row should be persisted so admins can still curate niche/popular flags.
    expect(store.creators.size).toBe(1);
  });

  it("YouTube creators created via handle+platform also short-circuit (no enqueue)", async () => {
    const res = await PUT(
      makeReq({ handle: "mkbhd", platform: "YOUTUBE" }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.creator.platform).toBe("YOUTUBE");
    expect(body.queued).toBe(false);
    expect(scrapeQueueAdd).not.toHaveBeenCalled();
  });
});
