/**
 * app/api/admin/ultra/va-profile/__tests__/route.test.ts
 *
 * Adversarial HTTP-handler tests for the SINGLE VaProfile writer (Inc 5, §2.4).
 * This is the throw-safe boundary that keeps dispatch from HOLDING posts: a VALID
 * admin PUT must persist a `workingHours` JSON that round-trips through the real
 * `buildShiftProfile` dispatch parser WITHOUT throwing, and every malformed
 * payload must be REJECTED 400 with NO write.
 *
 * Design choices that make these tests actually bite:
 *   - `@/lib/ultra/va-capacity` + `@/lib/ultra/schedule-context` are NOT mocked —
 *     the real capacity math + the real dispatch parser run against a mocked
 *     Prisma, so GET returns a real CapacityReport and PUT's pre-persist parser
 *     guard is exercised for real.
 *   - The value handed to `tx.vaProfile.upsert` is captured and independently fed
 *     to the real `buildShiftProfile`; a wrong persisted shape fails the round-trip.
 *   - `@prisma/client` is left REAL so `Prisma.DbNull` (the null-hours fallback)
 *     is the genuine sentinel, not a stub.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Prisma } from "@prisma/client";

// ── admin auth ───────────────────────────────────────────────────────────────
const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

// ── prisma (shared by the route + real va-capacity + real schedule-context) ──
const vaProfileFindUniqueMock = vi.hoisted(() => vi.fn());
const vaProfileUpsertMock = vi.hoisted(() => vi.fn());
const vaProfileUpdateMock = vi.hoisted(() => vi.fn());
const vaAssignmentFindManyMock = vi.hoisted(() => vi.fn());
const vaAssignmentCountMock = vi.hoisted(() => vi.fn());
const campaignFindManyMock = vi.hoisted(() => vi.fn());
const brandTeamFindFirstMock = vi.hoisted(() => vi.fn());
const transactionMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    vaProfile: {
      findUnique: (...a: unknown[]) => vaProfileFindUniqueMock(...a),
      upsert: (...a: unknown[]) => vaProfileUpsertMock(...a),
      update: (...a: unknown[]) => vaProfileUpdateMock(...a),
    },
    vaAssignment: {
      findMany: (...a: unknown[]) => vaAssignmentFindManyMock(...a),
      count: (...a: unknown[]) => vaAssignmentCountMock(...a),
    },
    campaign: { findMany: (...a: unknown[]) => campaignFindManyMock(...a) },
    brandTeamMember: { findFirst: (...a: unknown[]) => brandTeamFindFirstMock(...a) },
    $transaction: (...a: unknown[]) => transactionMock(...a),
  },
}));

import { GET, PUT, PATCH } from "../route";
import { buildShiftProfile } from "@/lib/ultra/schedule-context";

const ADMIN_OK = { userId: "admin-1", error: null };

function putReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/ultra/va-profile", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function getReq(vaUserId?: string): NextRequest {
  const url = vaUserId
    ? `http://localhost/api/admin/ultra/va-profile?vaUserId=${encodeURIComponent(vaUserId)}`
    : "http://localhost/api/admin/ultra/va-profile";
  return new NextRequest(url, { method: "GET" });
}

/** Realistic upsert: echoes back the persisted select shape (DbNull → SQL NULL → null). */
function wireUpsertEcho() {
  vaProfileUpsertMock.mockImplementation((args: any) => {
    const wh = args.create.workingHours;
    return Promise.resolve({
      timezone: args.create.timezone,
      workingHours: wh === Prisma.DbNull ? null : wh,
    });
  });
  // The route wraps the upsert in prisma.$transaction(fn, opts).
  transactionMock.mockImplementation((fn: any) =>
    fn({ vaProfile: { upsert: (...a: unknown[]) => vaProfileUpsertMock(...a) } }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue(ADMIN_OK);
  brandTeamFindFirstMock.mockResolvedValue({ id: "seat-1" }); // is a VA seat
  // capacity-guard reads (real math over these)
  vaAssignmentFindManyMock.mockResolvedValue([{ creatorUserId: "creator-1" }]);
  vaProfileFindUniqueMock.mockResolvedValue(null);
  campaignFindManyMock.mockResolvedValue([]);
  wireUpsertEcho();
});

// ─────────────────────────────────────────────────────────────────────────────
// PUT — the write. Valid payload persists a dispatch-compatible shape.
// ─────────────────────────────────────────────────────────────────────────────
describe("PUT — valid payload persists a shape that round-trips through buildShiftProfile", () => {
  it("upserts the EXACT JSON (breaks + scroll overrides) and it does NOT make the parser throw", async () => {
    const workingHours = {
      start: "12:00",
      end: "20:00",
      breaks: [{ start: "15:00", end: "15:30" }],
      prePostScrollMin: 12,
      postPostScrollMin: 6,
    };
    const res = await PUT(
      putReq({ vaUserId: "va-1", timezone: "America/Los_Angeles", workingHours }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);

    // upsert called once, inside a Serializable tx.
    expect(vaProfileUpsertMock).toHaveBeenCalledTimes(1);
    expect(transactionMock.mock.calls[0][1]).toEqual({
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });

    const args = vaProfileUpsertMock.mock.calls[0][0];
    expect(args.where).toEqual({ vaUserId: "va-1" });
    const persisted = args.create.workingHours;
    // Exact persisted JSON — scroll overrides kept as positive ints, no null/0.
    expect(persisted).toEqual({
      start: "12:00",
      end: "20:00",
      breaks: [{ start: "15:00", end: "15:30" }],
      prePostScrollMin: 12,
      postPostScrollMin: 6,
    });
    // create and update must persist the identical shape.
    expect(args.update.workingHours).toEqual(persisted);

    // The persisted JSON is dispatch-compatible: parser does not throw + maps right.
    const profile = buildShiftProfile({
      timezone: "America/Los_Angeles",
      workingHours: persisted,
    });
    expect(profile.shiftStartMin).toBe(720);
    expect(profile.shiftEndMin).toBe(1200);
    expect(profile.breaks).toEqual([{ startMin: 900, endMin: 930 }]);
    expect(profile.warmupPreMin).toBe(12);
    expect(profile.warmupPostMin).toBe(6);

    // Response echoes the saved shape.
    expect(body.profile.workingHours).toEqual(persisted);
    expect(body.profile.timezone).toBe("America/Los_Angeles");
  });

  it("omits absent scroll overrides entirely (never writes 0/null keys)", async () => {
    const res = await PUT(
      putReq({
        vaUserId: "va-1",
        timezone: "UTC",
        workingHours: { start: "09:00", end: "17:00" },
      }),
    );
    expect(res.status).toBe(200);
    const persisted = vaProfileUpsertMock.mock.calls[0][0].create.workingHours;
    expect(persisted).toEqual({ start: "09:00", end: "17:00", breaks: [] });
    expect("prePostScrollMin" in persisted).toBe(false);
    expect("postPostScrollMin" in persisted).toBe(false);
  });

  it("workingHours: null persists Prisma.DbNull (the only legal default fallback)", async () => {
    const res = await PUT(
      putReq({ vaUserId: "va-1", timezone: "America/New_York", workingHours: null }),
    );
    expect(res.status).toBe(200);
    const persisted = vaProfileUpsertMock.mock.calls[0][0].create.workingHours;
    expect(persisted).toBe(Prisma.DbNull);
    // SQL NULL → default 09:00–17:00 in the parser.
    const profile = buildShiftProfile({ timezone: "America/New_York", workingHours: null });
    expect(profile.shiftStartMin).toBe(540);
    expect(profile.shiftEndMin).toBe(1020);
    const body = await res.json();
    expect(body.profile.workingHours).toBeNull();
  });

  it("accepts the full-day boundary shift 00:00–23:59", async () => {
    const res = await PUT(
      putReq({
        vaUserId: "va-1",
        timezone: "UTC",
        workingHours: { start: "00:00", end: "23:59" },
      }),
    );
    expect(res.status).toBe(200);
    const persisted = vaProfileUpsertMock.mock.calls[0][0].create.workingHours;
    const profile = buildShiftProfile({ timezone: "UTC", workingHours: persisted });
    expect(profile.shiftStartMin).toBe(0);
    expect(profile.shiftEndMin).toBe(23 * 60 + 59);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PUT — every malformed payload is rejected 400 with NO write.
// ─────────────────────────────────────────────────────────────────────────────
describe("PUT — rejects malformed payloads 400 and NEVER writes", () => {
  async function expectRejected(body: unknown, status = 400) {
    const res = await PUT(putReq(body));
    expect(res.status).toBe(status);
    // No write, and (for 400) the seat lookup never even ran — validation is first.
    expect(vaProfileUpsertMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
    return res;
  }

  const base = { vaUserId: "va-1", timezone: "America/Los_Angeles" };

  it("rejects start >= end (equal)", async () => {
    await expectRejected({ ...base, workingHours: { start: "17:00", end: "17:00" } });
  });

  it("rejects start > end (inverted)", async () => {
    await expectRejected({ ...base, workingHours: { start: "18:00", end: "09:00" } });
  });

  it('rejects an out-of-range HH:MM ("25:00")', async () => {
    await expectRejected({ ...base, workingHours: { start: "25:00", end: "17:00" } });
  });

  it('rejects a bad minute field ("09:60")', async () => {
    await expectRejected({ ...base, workingHours: { start: "09:60", end: "17:00" } });
  });

  it("rejects a break that falls OUTSIDE the shift (parser would silently clamp)", async () => {
    await expectRejected({
      ...base,
      workingHours: { start: "12:00", end: "20:00", breaks: [{ start: "08:00", end: "09:00" }] },
    });
  });

  it("rejects a break whose start >= end", async () => {
    await expectRejected({
      ...base,
      workingHours: { start: "09:00", end: "17:00", breaks: [{ start: "12:30", end: "12:00" }] },
    });
  });

  it("rejects OVERLAPPING breaks", async () => {
    await expectRejected({
      ...base,
      workingHours: {
        start: "09:00",
        end: "18:00",
        breaks: [
          { start: "12:00", end: "13:00" },
          { start: "12:30", end: "13:30" },
        ],
      },
    });
  });

  it("rejects a zero / negative / float scroll override", async () => {
    await expectRejected({ ...base, workingHours: { start: "09:00", end: "17:00", prePostScrollMin: 0 } });
    vi.clearAllMocks();
    requireAdminMock.mockResolvedValue(ADMIN_OK);
    await expectRejected({ ...base, workingHours: { start: "09:00", end: "17:00", prePostScrollMin: -5 } });
    vi.clearAllMocks();
    requireAdminMock.mockResolvedValue(ADMIN_OK);
    await expectRejected({ ...base, workingHours: { start: "09:00", end: "17:00", postPostScrollMin: 5.5 } });
  });

  it("rejects a missing required field (no start)", async () => {
    await expectRejected({ ...base, workingHours: { end: "17:00" } });
  });

  it("rejects a bad IANA timezone", async () => {
    await expectRejected({
      vaUserId: "va-1",
      timezone: "Mars/Phobos",
      workingHours: { start: "09:00", end: "17:00" },
    });
  });

  it("rejects a missing vaUserId", async () => {
    await expectRejected({ timezone: "UTC", workingHours: null });
  });

  it("rejects a non-JSON body", async () => {
    await expectRejected("this is not json{{{");
  });

  it("rejects workingHours: {} (empty object — not the null fallback)", async () => {
    await expectRejected({ ...base, workingHours: {} });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PUT — authorization + seat targeting.
// ─────────────────────────────────────────────────────────────────────────────
describe("PUT — authz + seat", () => {
  it("403s a non-admin BEFORE reading the body or writing", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse403(),
    });
    const res = await PUT(
      putReq({ vaUserId: "va-1", timezone: "UTC", workingHours: null }),
    );
    expect(res.status).toBe(403);
    expect(brandTeamFindFirstMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("404s when the target userId is not a VA staff seat (valid payload, no write)", async () => {
    brandTeamFindFirstMock.mockResolvedValue(null);
    const res = await PUT(
      putReq({ vaUserId: "not-a-va", timezone: "UTC", workingHours: null }),
    );
    expect(res.status).toBe(404);
    expect(transactionMock).not.toHaveBeenCalled();
    expect(vaProfileUpsertMock).not.toHaveBeenCalled();
    // Seat lookup must be scoped to the VA role.
    const where = brandTeamFindFirstMock.mock.calls[0][0].where;
    expect(where.userId).toBe("not-a-va");
    expect(where.role).toBe("VA");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// GET — profile + a REAL capacity report.
// ─────────────────────────────────────────────────────────────────────────────
describe("GET — returns profile + a live capacity report", () => {
  it("403s a non-admin", async () => {
    requireAdminMock.mockResolvedValue({ userId: null, error: NextResponse403() });
    const res = await GET(getReq("va-1"));
    expect(res.status).toBe(403);
  });

  it("400s when vaUserId is absent", async () => {
    const res = await GET(getReq());
    expect(res.status).toBe(400);
  });

  it("returns null profile + a real feasible capacity report for a default-shift VA", async () => {
    // Default shift (no VaProfile row) = 09:00–17:00 → 480 usable min.
    // One brand campaign, 2 videos/day → 30 min required, phase-feasible.
    vaProfileFindUniqueMock.mockResolvedValue(null);
    vaAssignmentFindManyMock.mockResolvedValue([{ creatorUserId: "creator-1" }]);
    campaignFindManyMock.mockResolvedValue([
      { id: "camp-1", userId: "creator-1", dailyVideos: 2, postIntervalMin: 120, user: ENTITLED_MANAGED_CREATOR },
    ]);

    const res = await GET(getReq("va-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.profile).toBeNull();
    expect(body.capacity.usableMinutes).toBe(480);
    expect(body.capacity.requiredMinutes).toBe(30);
    expect(body.capacity.timeFeasible).toBe(true);
    expect(body.capacity.phaseFeasible).toBe(true);
    expect(body.capacity.ok).toBe(true);
  });

  it("reports an over-capacity roster as NOT ok (real math, not a stub)", async () => {
    // 1-hour shift = 60 usable; 40 videos × 15 = 600 required → infeasible.
    vaProfileFindUniqueMock.mockResolvedValue({
      timezone: "America/Los_Angeles",
      workingHours: { start: "09:00", end: "10:00" },
    });
    vaAssignmentFindManyMock.mockResolvedValue([{ creatorUserId: "creator-1" }]);
    campaignFindManyMock.mockResolvedValue([
      { id: "camp-1", userId: "creator-1", dailyVideos: 40, postIntervalMin: 120, user: ENTITLED_MANAGED_CREATOR },
    ]);

    const res = await GET(getReq("va-1"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.profile).toEqual({
      timezone: "America/Los_Angeles",
      workingHours: { start: "09:00", end: "10:00" },
    });
    expect(body.capacity.usableMinutes).toBe(60);
    expect(body.capacity.requiredMinutes).toBe(600);
    expect(body.capacity.timeFeasible).toBe(false);
    expect(body.capacity.ok).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PATCH — the per-VA creator cap (maxCreators). Admin-only; the lower-below-count
// guard must never orphan assignments; the count is read INSIDE the tx.
// ─────────────────────────────────────────────────────────────────────────────
function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/ultra/va-profile", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

/** Wire the tx client the PATCH handler runs its cap update inside. */
function wirePatchTx() {
  transactionMock.mockImplementation((fn: any) =>
    fn({
      brandTeamMember: { findFirst: (...a: unknown[]) => brandTeamFindFirstMock(...a) },
      vaProfile: {
        findUnique: (...a: unknown[]) => vaProfileFindUniqueMock(...a),
        update: (...a: unknown[]) => vaProfileUpdateMock(...a),
      },
      vaAssignment: { count: (...a: unknown[]) => vaAssignmentCountMock(...a) },
    }),
  );
}

describe("PATCH — per-VA creator cap (maxCreators)", () => {
  beforeEach(() => {
    // VA seat with an existing profile holding 2 assignments by default.
    brandTeamFindFirstMock.mockResolvedValue({ id: "seat-1" });
    vaProfileFindUniqueMock.mockResolvedValue({ id: "prof-1" });
    vaAssignmentCountMock.mockResolvedValue(2);
    vaProfileUpdateMock.mockResolvedValue({ maxCreators: 5 });
    wirePatchTx();
  });

  it("raises the cap and persists inside a Serializable tx", async () => {
    const res = await PATCH(patchReq({ vaUserId: "va-1", maxCreators: 5 }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, maxCreators: 5 });
    expect(vaProfileUpdateMock).toHaveBeenCalledWith({
      where: { vaUserId: "va-1" },
      data: { maxCreators: 5 },
      select: { maxCreators: true },
    });
    // The gating count was read from the tx client (Serializable) — closes the
    // race with a concurrent assignment slipping the VA over the new cap.
    expect(vaAssignmentCountMock).toHaveBeenCalledWith({ where: { vaUserId: "va-1" } });
    expect(transactionMock.mock.calls[0][1]).toEqual({
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
  });

  it("409s (no write) when lowering the cap below the current assignment count", async () => {
    vaAssignmentCountMock.mockResolvedValue(3); // VA already holds 3
    const res = await PATCH(patchReq({ vaUserId: "va-1", maxCreators: 2 }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatch(/currently manages 3 creators/i);
    expect(body.error).toMatch(/reassign 1/i);
    expect(vaProfileUpdateMock).not.toHaveBeenCalled();
  });

  it("allows lowering the cap DOWN TO the exact current count (boundary)", async () => {
    vaAssignmentCountMock.mockResolvedValue(3);
    vaProfileUpdateMock.mockResolvedValue({ maxCreators: 3 });
    const res = await PATCH(patchReq({ vaUserId: "va-1", maxCreators: 3 }));
    expect(res.status).toBe(200);
    expect(vaProfileUpdateMock).toHaveBeenCalled();
  });

  it("404s when the VA has no profile row yet (shift must be set first — no silent default shift)", async () => {
    vaProfileFindUniqueMock.mockResolvedValue(null);
    const res = await PATCH(patchReq({ vaUserId: "va-1", maxCreators: 5 }));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toMatch(/set this VA's shift/i);
    expect(vaProfileUpdateMock).not.toHaveBeenCalled();
  });

  it("404s when the target is not a VA staff seat", async () => {
    brandTeamFindFirstMock.mockResolvedValue(null);
    const res = await PATCH(patchReq({ vaUserId: "not-a-va", maxCreators: 5 }));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("VA not found");
    expect(vaProfileUpdateMock).not.toHaveBeenCalled();
  });

  it("403s a non-admin BEFORE reading the body or writing", async () => {
    requireAdminMock.mockResolvedValue({ userId: null, error: NextResponse403() });
    const res = await PATCH(patchReq({ vaUserId: "va-1", maxCreators: 5 }));
    expect(res.status).toBe(403);
    expect(transactionMock).not.toHaveBeenCalled();
    expect(vaProfileUpdateMock).not.toHaveBeenCalled();
  });

  it("rejects 0 / -1 / 11 / 3.5 with 400 and NEVER writes (zod int 1..10)", async () => {
    for (const bad of [0, -1, 11, 3.5]) {
      vi.clearAllMocks();
      requireAdminMock.mockResolvedValue(ADMIN_OK);
      wirePatchTx();
      const res = await PATCH(patchReq({ vaUserId: "va-1", maxCreators: bad }));
      expect(res.status).toBe(400);
      expect(transactionMock).not.toHaveBeenCalled();
      expect(vaProfileUpdateMock).not.toHaveBeenCalled();
    }
  });

  it('rejects a STRING "3" (not a number) with 400', async () => {
    const res = await PATCH(patchReq({ vaUserId: "va-1", maxCreators: "3" }));
    expect(res.status).toBe(400);
    expect(transactionMock).not.toHaveBeenCalled();
    expect(vaProfileUpdateMock).not.toHaveBeenCalled();
  });

  it("rejects a non-JSON body with 400", async () => {
    const res = await PATCH(patchReq("this is not json{{{"));
    expect(res.status).toBe(400);
    expect(vaProfileUpdateMock).not.toHaveBeenCalled();
  });
});

// Small helper: a real 403 NextResponse (avoids importing NextResponse at top just for this).
import { NextResponse } from "next/server";
import { ENTITLED_MANAGED_CREATOR } from "@/lib/va/__tests__/fixtures/managed-fulfilment";
function NextResponse403(): NextResponse {
  return NextResponse.json({ error: "Forbidden" }, { status: 403 });
}
