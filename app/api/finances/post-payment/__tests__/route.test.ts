/**
 * Tests for PATCH /api/finances/post-payment
 *
 * Covers the per-post payment-control endpoint that replaced the old
 * exclude-checkbox + override-pencil mechanism:
 *  - 401 for unauthenticated requests
 *  - 400 for invalid / empty bodies
 *  - ignorePayment maps to excludeFromEarnings
 *  - paymentOverride maps to manualEarningsOverride (incl. null to clear)
 *  - both fields applied together
 *  - UnifiedVideo id propagates to all linked PlatformPosts
 *  - standalone PlatformPost id updates one row
 *  - ownership enforcement (404 on non-owner)
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => {
  const prisma = {
    unifiedVideo: { findUnique: vi.fn() },
    unifiedVideoLink: { findMany: vi.fn(), findUnique: vi.fn() },
    platformPost: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    // The F4 in-tx guard wraps the write in a transaction and takes a
    // FOR UPDATE row lock. The mock tx IS the prisma mock, so in-tx
    // `tx.platformPost.update/updateMany` still hit the same spies the
    // existing assertions check, and $queryRaw is a harmless no-op here.
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) =>
    fn(prisma),
  );
  return { getServerSession: vi.fn(), prisma };
});

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: { providers: [] } }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));

import { PATCH } from "@/app/api/finances/post-payment/route";

/**
 * The group path re-reads the members UNDER the UnifiedVideo row lock. This
 * stub answers that lock (and logs the order of the lock / re-read / post
 * locks), returns `under.members` as the members AS OF the lock, and fires
 * `under.onLock` when the lock is taken — a writer (the repair, an unmatch)
 * that committed while this request waited.
 */
const under = {
  members: [] as { id: string; campaignId: string | null }[],
  onLock: null as null | (() => void),
  log: [] as string[],
};
function lockedGroup(members: { id: string; campaignId: string | null }[]) {
  under.members = members;
  mocks.prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
    const text = strings.join("?");
    if (text.includes('"UnifiedVideo"')) {
      under.log.push(text.includes("FOR UPDATE") ? "uv-lock" : "uv-read");
      under.onLock?.();
      return [{ id: "uv-1" }];
    }
    if (text.includes('"PlatformPost"')) under.log.push("post-locks");
    return [];
  });
  mocks.prisma.unifiedVideoLink.findMany.mockImplementation(async () => {
    under.log.push("members");
    return under.members.map((m) => ({
      platformPostId: m.id,
      platformPost: { connectedAccount: { campaignId: m.campaignId } },
    }));
  });
}
/** The pre-read the route does before its transaction (no deals in it). */
function preRead(ids: string[]) {
  mocks.prisma.unifiedVideo.findUnique.mockResolvedValue({
    userId: USER_ID,
    links: ids.map((platformPostId) => ({
      platformPostId,
      platformPost: { manualEarningsOverride: null, overrideSource: null },
    })),
  });
}
const writtenIds = () =>
  (mocks.prisma.platformPost.updateMany.mock.calls.at(-1)?.[0] as { where: { id: { in: string[] } } } | undefined)
    ?.where.id.in.slice().sort();

const USER_ID = "user-pp";

function authed() {
  mocks.getServerSession.mockResolvedValue({ user: { id: USER_ID } });
}
function unauthed() {
  mocks.getServerSession.mockResolvedValue(null);
}

function patchRequest(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/finances/post-payment", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("PATCH /api/finances/post-payment", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: not a UnifiedVideo, IS a standalone post owned by USER_ID.
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(null);
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: { userId: USER_ID },
    });
    mocks.prisma.platformPost.update.mockResolvedValue({ id: "pp-1" });
    mocks.prisma.platformPost.updateMany.mockResolvedValue({ count: 2 });
    // Ungrouped by default — the sibling-aware standalone guard finds no group.
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([]);
    // F3b: the in-tx membership re-resolve defaults to "still standalone".
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue(null);
    // F4 in-tx guard defaults: no row lock rows, no brand-locked member.
    mocks.prisma.$queryRaw.mockResolvedValue([]);
    mocks.prisma.platformPost.findMany.mockResolvedValue([]);
    // clearAllMocks() wipes call history but NOT implementations; re-assert the
    // tx passthrough defensively so the write always runs inside the mock tx.
    mocks.prisma.$transaction.mockImplementation(
      async (fn: (tx: typeof mocks.prisma) => unknown) => fn(mocks.prisma),
    );
    under.members = [];
    under.onLock = null;
    under.log = [];
  });

  // ── Auth ──────────────────────────────────────────────────────────────────

  it("returns 401 when not authenticated", async () => {
    unauthed();
    const res = await PATCH(patchRequest({ earningId: "pp-1", ignorePayment: true }));
    expect(res.status).toBe(401);
  });

  // ── Validation ─────────────────────────────────────────────────────────────

  it("returns 400 when neither ignorePayment nor paymentOverride is given", async () => {
    authed();
    const res = await PATCH(patchRequest({ earningId: "pp-1" }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when earningId is missing", async () => {
    authed();
    const res = await PATCH(patchRequest({ ignorePayment: true }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when paymentOverride is negative", async () => {
    authed();
    const res = await PATCH(patchRequest({ earningId: "pp-1", paymentOverride: -5 }));
    expect(res.status).toBe(400);
  });

  it("returns 400 for invalid JSON body", async () => {
    authed();
    const bad = new NextRequest("http://localhost/api/finances/post-payment", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: "{not json",
    });
    const res = await PATCH(bad);
    expect(res.status).toBe(400);
  });

  // ── Ignore payment ─────────────────────────────────────────────────────────

  it("ignorePayment:true writes excludeFromEarnings:true on the post", async () => {
    authed();
    const res = await PATCH(patchRequest({ earningId: "pp-1", ignorePayment: true }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { excludeFromEarnings: true },
    });
  });

  it("ignorePayment:false writes excludeFromEarnings:false (un-ignore)", async () => {
    authed();
    await PATCH(patchRequest({ earningId: "pp-1", ignorePayment: false }));
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { excludeFromEarnings: false },
    });
  });

  // ── Override ───────────────────────────────────────────────────────────────

  it("paymentOverride:number writes manualEarningsOverride + SELF attribution", async () => {
    authed();
    await PATCH(patchRequest({ earningId: "pp-1", paymentOverride: 42.5 }));
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      // A creator self-override marks SELF; the brand-only original/reason are
      // nulled (a self-edit clears any lingering brand attribution).
      data: {
        manualEarningsOverride: 42.5,
        overrideSource: "SELF",
        overrideOriginalCents: null,
        overrideReason: null,
      },
    });
  });

  it("paymentOverride:null clears the override AND all attribution", async () => {
    authed();
    await PATCH(patchRequest({ earningId: "pp-1", paymentOverride: null }));
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: {
        manualEarningsOverride: null,
        overrideSource: null,
        overrideOriginalCents: null,
        overrideReason: null,
      },
    });
  });

  it("paymentOverride:0 is accepted as a valid override", async () => {
    authed();
    const res = await PATCH(patchRequest({ earningId: "pp-1", paymentOverride: 0 }));
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: {
        manualEarningsOverride: 0,
        overrideSource: "SELF",
        overrideOriginalCents: null,
        overrideReason: null,
      },
    });
  });

  it("both fields are written together when both provided", async () => {
    authed();
    await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true, paymentOverride: 10 }),
    );
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: {
        excludeFromEarnings: true,
        manualEarningsOverride: 10,
        overrideSource: "SELF",
        overrideOriginalCents: null,
        overrideReason: null,
      },
    });
  });

  it("a creator can NEVER stamp BRAND source — a forged overrideSource is ignored (server forces SELF)", async () => {
    authed();
    // A malicious body tries to forge brand attribution. The zod schema does not
    // accept overrideSource, so it's stripped; the route hard-codes SELF.
    await PATCH(
      patchRequest({
        earningId: "pp-1",
        paymentOverride: 20,
        overrideSource: "BRAND",
        overrideOriginalCents: 999,
        overrideReason: "faked brand note",
      } as Record<string, unknown>),
    );
    const arg = mocks.prisma.platformPost.update.mock.calls[0][0];
    expect(arg.data.overrideSource).toBe("SELF");
    expect(arg.data.overrideOriginalCents).toBeNull();
    expect(arg.data.overrideReason).toBeNull();
  });

  it("ignorePayment alone writes NO override attribution (leaves the override untouched)", async () => {
    authed();
    await PATCH(patchRequest({ earningId: "pp-1", ignorePayment: true }));
    const arg = mocks.prisma.platformPost.update.mock.calls[0][0];
    expect(arg.data).toEqual({ excludeFromEarnings: true });
    expect(arg.data).not.toHaveProperty("overrideSource");
  });

  // ── UnifiedVideo propagation ───────────────────────────────────────────────

  it("UnifiedVideo id propagates the change to every member on the group's ONE deal", async () => {
    authed();
    lockedGroup([
      { id: "pp-a", campaignId: "camp-a" },
      { id: "pp-b", campaignId: "camp-a" },
    ]);
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue({
      userId: USER_ID,
      links: [
        {
          platformPostId: "pp-a",
          platformPost: { manualEarningsOverride: null, overrideSource: null },
        },
        {
          platformPostId: "pp-b",
          platformPost: { manualEarningsOverride: null, overrideSource: null },
        },
      ],
    });

    const res = await PATCH(
      patchRequest({ earningId: "uv-1", paymentOverride: 30 }),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.updatedRows).toBe(2);
    expect(mocks.prisma.platformPost.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["pp-a", "pp-b"] } },
      data: {
        manualEarningsOverride: 30,
        overrideSource: "SELF",
        overrideOriginalCents: null,
        overrideReason: null,
      },
    });
    // Should NOT fall through to the standalone path
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  // ── Deal scoping on the group path (2026-11-05) ────────────────────────────
  // Pay reads each copy under ITS OWN account's deal, so a group-wide write
  // paid a SELF override once per deal after a rebind. The write goes ONLY to
  // members on the deal being paid, read under the UnifiedVideo row lock.

  it("a group-wide SELF override on {A-IG, null-TT} writes ONLY the deal-A member", async () => {
    authed();
    preRead(["pp-ig", "pp-tt"]);
    lockedGroup([
      { id: "pp-ig", campaignId: "camp-a" },
      { id: "pp-tt", campaignId: null },
    ]);
    const res = await PATCH(patchRequest({ earningId: "uv-1", paymentOverride: 50 }));
    expect(res.status).toBe(200);
    expect(writtenIds()).toEqual(["pp-ig"]);
  });

  it("CLEARING (null) an override uses the same deal scoping", async () => {
    authed();
    preRead(["pp-ig", "pp-tt"]);
    lockedGroup([
      { id: "pp-ig", campaignId: "camp-a" },
      { id: "pp-tt", campaignId: null },
    ]);
    await PATCH(patchRequest({ earningId: "uv-1", paymentOverride: null }));
    expect(writtenIds()).toEqual(["pp-ig"]);
  });

  it("refuses (409) a group on NO deal — nothing is written", async () => {
    authed();
    preRead(["pp-ig", "pp-tt"]);
    lockedGroup([
      { id: "pp-ig", campaignId: null },
      { id: "pp-tt", campaignId: null },
    ]);
    const res = await PATCH(patchRequest({ earningId: "uv-1", paymentOverride: 50 }));
    expect(res.status).toBe(409);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("refuses (409) a group on TWO deals when no campaignId names the deal — never guesses", async () => {
    authed();
    preRead(["pp-ig", "pp-tt"]);
    lockedGroup([
      { id: "pp-ig", campaignId: "camp-a" },
      { id: "pp-tt", campaignId: "camp-b" },
    ]);
    const res = await PATCH(patchRequest({ earningId: "uv-1", paymentOverride: 50 }));
    expect(res.status).toBe(409);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("with campaignId, a two-deal group writes ONLY that deal's members", async () => {
    authed();
    preRead(["pp-ig", "pp-tt", "pp-yt"]);
    lockedGroup([
      { id: "pp-ig", campaignId: "camp-a" },
      { id: "pp-tt", campaignId: "camp-b" },
      { id: "pp-yt", campaignId: null },
    ]);
    const res = await PATCH(
      patchRequest({ earningId: "uv-1", campaignId: "camp-b", paymentOverride: 50 }),
    );
    expect(res.status).toBe(200);
    expect(writtenIds()).toEqual(["pp-tt"]);
  });

  it("bulk = one PATCH per earning: each request's OWN campaignId scopes ITS write", async () => {
    // Two requests on the same two-deal group, as the bulk bar sends them
    // when two rows point at it with different deals.
    authed();
    preRead(["pp-ig", "pp-tt"]);
    lockedGroup([
      { id: "pp-ig", campaignId: "camp-a" },
      { id: "pp-tt", campaignId: "camp-b" },
    ]);
    await PATCH(patchRequest({ earningId: "uv-1", campaignId: "camp-a", paymentOverride: 20 }));
    expect(writtenIds()).toEqual(["pp-ig"]);
    await PATCH(patchRequest({ earningId: "uv-1", campaignId: "camp-b", paymentOverride: 20 }));
    expect(writtenIds()).toEqual(["pp-tt"]);
  });

  it("refuses (400) a campaignId that is not a deal of the group", async () => {
    authed();
    preRead(["pp-ig"]);
    lockedGroup([{ id: "pp-ig", campaignId: "camp-a" }]);
    const res = await PATCH(
      patchRequest({ earningId: "uv-1", campaignId: "camp-z", paymentOverride: 50 }),
    );
    expect(res.status).toBe(400);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("takes the UnifiedVideo lock FIRST, then re-reads the members, then the post locks", async () => {
    authed();
    preRead(["pp-a"]);
    lockedGroup([{ id: "pp-a", campaignId: "camp-a" }]);
    await PATCH(patchRequest({ earningId: "uv-1", paymentOverride: 5 }));
    expect(under.log).toEqual(["uv-lock", "members", "post-locks"]);
  });

  it("group path: retries ONCE on a deadlock (P2034), then writes", async () => {
    authed();
    preRead(["pp-a"]);
    lockedGroup([{ id: "pp-a", campaignId: "camp-a" }]);
    let calls = 0;
    mocks.prisma.$transaction.mockImplementation(async (fn: (tx: typeof mocks.prisma) => unknown) => {
      calls++;
      if (calls === 1) throw Object.assign(new Error("deadlock"), { code: "P2034" });
      return fn(mocks.prisma);
    });
    const res = await PATCH(patchRequest({ earningId: "uv-1", paymentOverride: 5 }));
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
  });

  it("group path: a conflict that persists (P2010 wrapping 40P01, twice) is a retryable 409", async () => {
    authed();
    preRead(["pp-a"]);
    lockedGroup([{ id: "pp-a", campaignId: "camp-a" }]);
    let calls = 0;
    mocks.prisma.$transaction.mockImplementation(async () => {
      calls++;
      throw Object.assign(new Error("raw deadlock"), { code: "P2010", meta: { code: "40P01" } });
    });
    const res = await PATCH(patchRequest({ earningId: "uv-1", paymentOverride: 5 }));
    expect(res.status).toBe(409);
    expect((await res.json()).retryable).toBe(true);
    expect(calls).toBe(2);
  });

  it("standalone path, GROUPED post: the UnifiedVideo lock FIRST, then the post's row", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: null,
      overrideSource: null,
      unifiedVideoLink: { unifiedVideoId: "uv-7" },
      connectedAccount: { userId: USER_ID },
    });
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({ unifiedVideoId: "uv-7" });
    const log: string[] = [];
    mocks.prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const text = strings.join("?");
      log.push(text.includes('"UnifiedVideo"') ? "uv" : text.includes('"PlatformPost"') ? "pp" : "?");
      return [];
    });
    const res = await PATCH(patchRequest({ earningId: "pp-1", paymentOverride: 5 }));
    expect(res.status).toBe(200);
    expect(log).toEqual(["uv", "pp"]);
  });

  it("standalone path, UNGROUPED post: the post's row only (no group lock)", async () => {
    authed();
    const log: string[] = [];
    mocks.prisma.$queryRaw.mockImplementation(async (strings: TemplateStringsArray) => {
      const text = strings.join("?");
      log.push(text.includes('"UnifiedVideo"') ? "uv" : text.includes('"PlatformPost"') ? "pp" : "?");
      return [];
    });
    await PATCH(patchRequest({ earningId: "pp-1", paymentOverride: 5 }));
    expect(log).toEqual(["pp"]);
  });

  it("RACE: the repair split B1 off between the pre-read and the lock — B1 is untouched", async () => {
    authed();
    // Pre-read: A1, A2, B1. While this request waited on the lock, the repair
    // unlinked B1 (deal B) from the group.
    preRead(["pp-a1", "pp-a2", "pp-b1"]);
    lockedGroup([
      { id: "pp-a1", campaignId: "camp-a" },
      { id: "pp-a2", campaignId: "camp-a" },
      { id: "pp-b1", campaignId: "camp-b" },
    ]);
    under.onLock = () => {
      under.members = under.members.filter((m) => m.id !== "pp-b1");
    };
    const res = await PATCH(
      patchRequest({ earningId: "uv-1", campaignId: "camp-a", paymentOverride: 50 }),
    );
    expect(res.status).toBe(200);
    expect(writtenIds()).toEqual(["pp-a1", "pp-a2"]);
  });

  it("RACE: a same-deal member removed while this request waited is untouched (re-read under the lock)", async () => {
    authed();
    preRead(["pp-a1", "pp-a2"]);
    lockedGroup([
      { id: "pp-a1", campaignId: "camp-a" },
      { id: "pp-a2", campaignId: "camp-a" },
    ]);
    under.onLock = () => {
      under.members = under.members.filter((m) => m.id !== "pp-a2");
    };
    await PATCH(patchRequest({ earningId: "uv-1", paymentOverride: 50 }));
    expect(writtenIds()).toEqual(["pp-a1"]);
  });

  // ── Ownership ──────────────────────────────────────────────────────────────

  it("returns 404 when the post belongs to another user", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      connectedAccount: { userId: "someone-else" },
    });
    const res = await PATCH(patchRequest({ earningId: "pp-1", ignorePayment: true }));
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("returns 404 when a UnifiedVideo belongs to another user", async () => {
    authed();
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue({
      userId: "someone-else",
      links: [{ platformPostId: "pp-a" }],
    });
    const res = await PATCH(patchRequest({ earningId: "uv-1", ignorePayment: true }));
    expect(res.status).toBe(404);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("returns 404 when the earningId matches nothing", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue(null);
    const res = await PATCH(patchRequest({ earningId: "ghost", ignorePayment: true }));
    expect(res.status).toBe(404);
  });

  // ── Brand-lock guard (money safety) ─────────────────────────────────────────
  // A creator may NOT clear or overwrite a payout amount their BRAND set. The
  // check reads the CURRENT stored overrideSource, never the request body.

  /** A standalone post the creator owns whose CURRENT override was set by the
   *  brand (manualEarningsOverride set + overrideSource "BRAND"). */
  function brandLockedStandalone() {
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: 42.5,
      overrideSource: "BRAND",
      connectedAccount: { userId: USER_ID },
    });
  }

  it("403s a creator CLEARING a brand-set override (standalone) — DB untouched", async () => {
    authed();
    brandLockedStandalone();
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", paymentOverride: null }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/your brand set this payout amount/i);
    // The override row must be left exactly as the brand set it.
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("403s a creator OVERWRITING a brand-set override with a new amount (standalone)", async () => {
    authed();
    brandLockedStandalone();
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", paymentOverride: 5 }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("cannot be laundered: body overrideSource/SELF against a stored BRAND override still 403s", async () => {
    authed();
    brandLockedStandalone();
    // The malicious body claims SELF; the guard reads the STORED source (BRAND).
    const res = await PATCH(
      patchRequest({
        earningId: "pp-1",
        paymentOverride: 5,
        overrideSource: "SELF",
      } as Record<string, unknown>),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("403s a creator clearing a brand override on a GROUP (any brand-locked member)", async () => {
    authed();
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue({
      userId: USER_ID,
      links: [
        {
          platformPostId: "pp-a",
          platformPost: { manualEarningsOverride: 42.5, overrideSource: "BRAND" },
        },
        {
          platformPostId: "pp-b",
          platformPost: { manualEarningsOverride: 42.5, overrideSource: "BRAND" },
        },
      ],
    });
    const res = await PATCH(
      patchRequest({ earningId: "uv-1", paymentOverride: null }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("403s a creator overwriting a brand override on a GROUP", async () => {
    authed();
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue({
      userId: USER_ID,
      links: [
        {
          platformPostId: "pp-a",
          platformPost: { manualEarningsOverride: 42.5, overrideSource: "BRAND" },
        },
      ],
    });
    const res = await PATCH(
      patchRequest({ earningId: "uv-1", paymentOverride: 12 }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("still lets a creator OVERWRITE their OWN self override (standalone)", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: 20,
      overrideSource: "SELF",
      connectedAccount: { userId: USER_ID },
    });
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", paymentOverride: 35 }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: {
        manualEarningsOverride: 35,
        overrideSource: "SELF",
        overrideOriginalCents: null,
        overrideReason: null,
      },
    });
  });

  it("still lets a creator CLEAR their OWN self override (standalone)", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: 20,
      overrideSource: "SELF",
      connectedAccount: { userId: USER_ID },
    });
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", paymentOverride: null }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalled();
  });

  it("still lets a creator edit a LEGACY null-source override (back-compat)", async () => {
    authed();
    // Pre-attribution override: amount set, source null → treated as the
    // creator's own, freely editable.
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: 20,
      overrideSource: null,
      connectedAccount: { userId: USER_ID },
    });
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", paymentOverride: 35 }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalled();
  });

  // ── Exclude direction: excluding a brand-locked video also erases the
  // brand's decision (zeroes its payout), so it is blocked too. UN-excluding is
  // allowed — restoring a brand-decided payout doesn't contradict the brand.

  it("403s a creator EXCLUDING (ignorePayment:true) a brand-locked video — DB untouched", async () => {
    authed();
    brandLockedStandalone();
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/your brand set this payout amount/i);
    // The override row + its ignore flag must be left exactly as the brand set.
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("ALLOWS a creator to UN-exclude (ignorePayment:false) a brand-locked video", async () => {
    authed();
    brandLockedStandalone();
    // Restoring the brand-decided payout is permitted; only excluding is blocked.
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: false }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { excludeFromEarnings: false },
    });
  });

  it("ALLOWS a creator to exclude their OWN self-override video", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: 20,
      overrideSource: "SELF",
      connectedAccount: { userId: USER_ID },
    });
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { excludeFromEarnings: true },
    });
  });

  it("ALLOWS a creator to exclude a legacy null-source override video", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: 20,
      overrideSource: null,
      connectedAccount: { userId: USER_ID },
    });
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalled();
  });

  it("ALLOWS excluding a video with NO override at all", async () => {
    authed();
    // Default beforeEach mock: no override fields → not brand-locked.
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { excludeFromEarnings: true },
    });
  });

  it("403s a creator EXCLUDING a brand-locked GROUP", async () => {
    authed();
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue({
      userId: USER_ID,
      links: [
        {
          platformPostId: "pp-a",
          platformPost: { manualEarningsOverride: 42.5, overrideSource: "BRAND" },
        },
      ],
    });
    const res = await PATCH(
      patchRequest({ earningId: "uv-1", ignorePayment: true }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  // ── Sibling bypass (round-3 REJECT): a group member addressed by its OWN
  // post id hits the STANDALONE branch (unifiedVideo.findUnique(postId)=null).
  // Acting on a NON-locked sibling B zeroes the whole group's pay, erasing the
  // brand override on sibling A. The standalone guard must be group-aware.

  /** Target B is itself non-locked but lives in a group whose sibling A carries
   *  a brand override (e.g. B was linked AFTER the override, so it never got the
   *  brand attribution copied to it). B is addressed by its own post id. */
  function nonLockedSiblingOfBrandLockedGroup() {
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(null); // B.id is a post id
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-b",
      manualEarningsOverride: null,
      overrideSource: null,
      unifiedVideoLink: { unifiedVideoId: "uv-1" },
      connectedAccount: { userId: USER_ID },
    });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPost: { manualEarningsOverride: null, overrideSource: null } }, // B
      { platformPost: { manualEarningsOverride: 42.5, overrideSource: "BRAND" } }, // A (locked)
    ]);
  }

  it("403s EXCLUDING a non-locked sibling of a brand-locked group (the confirmed repro) — DB untouched", async () => {
    authed();
    nonLockedSiblingOfBrandLockedGroup();
    const res = await PATCH(
      patchRequest({ earningId: "pp-b", ignorePayment: true }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("403s OVERRIDING (set) a non-locked sibling of a brand-locked group", async () => {
    authed();
    nonLockedSiblingOfBrandLockedGroup();
    const res = await PATCH(
      patchRequest({ earningId: "pp-b", paymentOverride: 5 }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("403s CLEARING (null) an override via a non-locked sibling of a brand-locked group", async () => {
    authed();
    nonLockedSiblingOfBrandLockedGroup();
    const res = await PATCH(
      patchRequest({ earningId: "pp-b", paymentOverride: null }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("403s a CROSS-CAMPAIGN sibling (B on a different campaign than the brand-locked A)", async () => {
    authed();
    // The group membership query returns EVERY member regardless of campaign,
    // so a corrupt cross-campaign group still fails closed.
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(null);
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-b",
      manualEarningsOverride: null,
      overrideSource: null,
      unifiedVideoLink: { unifiedVideoId: "uv-x" },
      connectedAccount: { userId: USER_ID },
    });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPost: { manualEarningsOverride: null, overrideSource: null } },
      { platformPost: { manualEarningsOverride: 99, overrideSource: "BRAND" } },
    ]);
    const res = await PATCH(
      patchRequest({ earningId: "pp-b", ignorePayment: true }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("ALLOWS a sibling edit when the group has NO brand-locked member (no over-block)", async () => {
    authed();
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue(null);
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-b",
      manualEarningsOverride: null,
      overrideSource: null,
      unifiedVideoLink: { unifiedVideoId: "uv-1" },
      connectedAccount: { userId: USER_ID },
    });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPost: { manualEarningsOverride: null, overrideSource: null } },
      { platformPost: { manualEarningsOverride: 15, overrideSource: "SELF" } },
    ]);
    const res = await PATCH(
      patchRequest({ earningId: "pp-b", ignorePayment: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-b" },
      data: { excludeFromEarnings: true },
    });
  });

  it("does NOT run the group query for an UNGROUPED standalone post", async () => {
    authed();
    // Default beforeEach post has no unifiedVideoLink → single-row check only.
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.unifiedVideoLink.findMany).not.toHaveBeenCalled();
  });

  // ── F4: in-transaction TOCTOU close ─────────────────────────────────────────
  // The pre-read is beatable — a creator can straddle the brand's override write.
  // The write now runs inside a transaction that RE-READS the source under a row
  // lock; a brand override that lands AFTER the clean pre-read is caught here.

  it("403s when a brand override lands between the pre-read and the write (standalone) — write blocked", async () => {
    authed();
    // First findUnique (ownership + pre-read guard) sees a CLEAN row; the SECOND
    // (in-tx, under FOR UPDATE) sees the brand override that just committed.
    mocks.prisma.platformPost.findUnique
      .mockResolvedValueOnce({
        id: "pp-1",
        manualEarningsOverride: null,
        overrideSource: null,
        connectedAccount: { userId: USER_ID },
      })
      .mockResolvedValue({
        manualEarningsOverride: 42.5,
        overrideSource: "BRAND",
      });
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", paymentOverride: null }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/your brand set this payout amount/i);
    // The write inside the tx must never run.
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("403s when a brand override lands between the pre-read and the write (GROUP) — updateMany blocked", async () => {
    authed();
    lockedGroup([
      { id: "pp-a", campaignId: "camp-a" },
      { id: "pp-b", campaignId: "camp-a" },
    ]);
    // Pre-read sees a clean group; the in-tx re-read (platformPost.findMany under
    // lock) sees a member that is now brand-locked.
    mocks.prisma.unifiedVideo.findUnique.mockResolvedValue({
      userId: USER_ID,
      links: [
        {
          platformPostId: "pp-a",
          platformPost: { manualEarningsOverride: null, overrideSource: null },
        },
        {
          platformPostId: "pp-b",
          platformPost: { manualEarningsOverride: null, overrideSource: null },
        },
      ],
    });
    mocks.prisma.platformPost.findMany.mockResolvedValue([
      { manualEarningsOverride: null, overrideSource: null },
      { manualEarningsOverride: 42.5, overrideSource: "BRAND" },
    ]);
    const res = await PATCH(
      patchRequest({ earningId: "uv-1", paymentOverride: 12 }),
    );
    expect(res.status).toBe(403);
    expect(mocks.prisma.platformPost.updateMany).not.toHaveBeenCalled();
  });

  it("un-exclude (ignorePayment:false) never triggers the in-tx brand-lock re-read (does not touch a brand decision)", async () => {
    authed();
    // A brand-locked row that the pre-read would 403 on for an EXCLUDE is fine to
    // UN-exclude — touchesBrandDecision is false, so the in-tx guard is skipped
    // and the write proceeds (restoring the brand-decided payout).
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: 42.5,
      overrideSource: "BRAND",
      connectedAccount: { userId: USER_ID },
    });
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: false }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { excludeFromEarnings: false },
    });
    // The FOR UPDATE re-read only runs when a brand decision is at stake.
    expect(mocks.prisma.platformPost.findMany).not.toHaveBeenCalled();
  });

  // ── F3b: standalone→group membership race ───────────────────────────────────
  // The pre-read can see a post STANDALONE, then a concurrent link pulls it into
  // a brand group before the write. The in-tx path RE-RESOLVES membership under
  // lock (never trusts the pre-tx snapshot) and fails closed.

  it("F3b: 403s when a concurrent link moves a STANDALONE post into a brand group after the pre-read", async () => {
    authed();
    // Pre-read: pp-1 is standalone (no unifiedVideoLink) and clean → the pre-tx
    // guard passes. The in-tx re-resolve now finds the post inside group uv-9,
    // whose sibling carries a brand override → excluding pp-1 would zero it.
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: null,
      overrideSource: null,
      unifiedVideoLink: null,
      connectedAccount: { userId: USER_ID },
    });
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({
      unifiedVideoId: "uv-9",
    });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPost: { manualEarningsOverride: null, overrideSource: null } },
      { platformPost: { manualEarningsOverride: 42.5, overrideSource: "BRAND" } },
    ]);
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true }),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toMatch(/your brand set this payout amount/i);
    // The stale standalone view would have let this write through — the fresh
    // re-resolve is the ONLY thing that catches it.
    expect(mocks.prisma.platformPost.update).not.toHaveBeenCalled();
  });

  it("F3b: does NOT over-block when the in-tx re-resolve finds a group with NO brand-locked member", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: null,
      overrideSource: null,
      unifiedVideoLink: null,
      connectedAccount: { userId: USER_ID },
    });
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue({
      unifiedVideoId: "uv-9",
    });
    mocks.prisma.unifiedVideoLink.findMany.mockResolvedValue([
      { platformPost: { manualEarningsOverride: null, overrideSource: null } },
      { platformPost: { manualEarningsOverride: 15, overrideSource: "SELF" } },
    ]);
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { excludeFromEarnings: true },
    });
  });

  it("F3b: a genuinely standalone post (re-resolve finds no group) still writes normally", async () => {
    authed();
    mocks.prisma.platformPost.findUnique.mockResolvedValue({
      id: "pp-1",
      manualEarningsOverride: null,
      overrideSource: null,
      unifiedVideoLink: null,
      connectedAccount: { userId: USER_ID },
    });
    // Re-resolve returns null (still standalone) → single-row self check.
    mocks.prisma.unifiedVideoLink.findUnique.mockResolvedValue(null);
    const res = await PATCH(
      patchRequest({ earningId: "pp-1", ignorePayment: true }),
    );
    expect(res.status).toBe(200);
    expect(mocks.prisma.platformPost.update).toHaveBeenCalledWith({
      where: { id: "pp-1" },
      data: { excludeFromEarnings: true },
    });
  });
});
