/**
 * Inc 5 — admin-auth + VA-card adversarial suite.
 *
 * Area: admin-auth-va-card. Covers the AUTHORIZATION boundary and read-model
 * guarantees for the VaProfile writer, the VA-facing read-only hours card, the
 * notify-only "request change" endpoint, and the admin brandContactNote write.
 *
 * These are NEGATIVE / edge tests: they assert EXACT status codes, saved shapes,
 * and the absence of side effects — not "does not throw".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";

// ─── Shared module mocks (hoisted) ──────────────────────────────────────────

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

const requireVaMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/va/auth", () => ({
  requireVa: (...a: unknown[]) => requireVaMock(...a),
  VA_ROLE: "VA",
}));

const checkVaCapacityMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/ultra/va-capacity", () => ({
  checkVaCapacity: (...a: unknown[]) => checkVaCapacityMock(...a),
  capacityRejectionMessage: () => "capacity rejected",
}));

const checkRateLimitMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => checkRateLimitMock(...a),
}));

const notifyAdminsInAppMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify-admins", () => ({
  notifyAdminsInApp: (...a: unknown[]) => notifyAdminsInAppMock(...a),
}));

vi.mock("@/lib/notification-service", () => ({
  notifyCampaignPayUpdated: vi.fn().mockResolvedValue(undefined),
  notifyCampaignRetired: vi.fn().mockResolvedValue(undefined),
  createNotification: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/drive/custom-times", () => ({
  syncDriveCustomTimesForCampaigns: vi.fn().mockResolvedValue(undefined),
}));

// Prisma delegate mocks — one shared client across every route under test.
const vaProfileFindUnique = vi.hoisted(() => vi.fn());
const vaProfileUpsert = vi.hoisted(() => vi.fn());
const vaProfileUpdate = vi.hoisted(() => vi.fn());
const vaProfileCreate = vi.hoisted(() => vi.fn());
const brandTeamFindFirst = vi.hoisted(() => vi.fn());
const campaignFindUnique = vi.hoisted(() => vi.fn());
const campaignFindMany = vi.hoisted(() => vi.fn());
const campaignFindFirst = vi.hoisted(() => vi.fn());
const campaignUpdate = vi.hoisted(() => vi.fn());
const campaignUpdateMany = vi.hoisted(() => vi.fn());
const userFindUnique = vi.hoisted(() => vi.fn());
const nicheFindUnique = vi.hoisted(() => vi.fn());
const vaAssignmentFindMany = vi.hoisted(() => vi.fn());
const transactionMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    vaProfile: {
      findUnique: (...a: unknown[]) => vaProfileFindUnique(...a),
      upsert: (...a: unknown[]) => vaProfileUpsert(...a),
      update: (...a: unknown[]) => vaProfileUpdate(...a),
      create: (...a: unknown[]) => vaProfileCreate(...a),
    },
    brandTeamMember: {
      findFirst: (...a: unknown[]) => brandTeamFindFirst(...a),
    },
    campaign: {
      findUnique: (...a: unknown[]) => campaignFindUnique(...a),
      findMany: (...a: unknown[]) => campaignFindMany(...a),
      findFirst: (...a: unknown[]) => campaignFindFirst(...a),
      update: (...a: unknown[]) => campaignUpdate(...a),
      updateMany: (...a: unknown[]) => campaignUpdateMany(...a),
    },
    user: { findUnique: (...a: unknown[]) => userFindUnique(...a) },
    niche: { findUnique: (...a: unknown[]) => nicheFindUnique(...a) },
    vaAssignment: {
      findMany: (...a: unknown[]) => vaAssignmentFindMany(...a),
    },
    $transaction: (...a: unknown[]) => transactionMock(...a),
  },
}));

// Route handlers under test (imported after mocks are declared).
import {
  GET as vaProfileAdminGET,
  PUT as vaProfilePUT,
} from "@/app/api/admin/ultra/va-profile/route";
import { GET as vaCardGET } from "@/app/api/va/profile/route";
import { POST as requestChangePOST } from "@/app/api/va/profile/request-change/route";
import { PATCH as adminCampaignPATCH } from "@/app/api/admin/campaigns/[id]/route";

// ─── Helpers ────────────────────────────────────────────────────────────────

function adminOk() {
  requireAdminMock.mockResolvedValue({ userId: "admin-1", error: null });
}
function notAdmin403() {
  requireAdminMock.mockResolvedValue({
    userId: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  });
}
function unauthenticated401() {
  requireAdminMock.mockResolvedValue({
    userId: null,
    error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
  });
}
function vaOk(vaUserId = "va-1") {
  requireVaMock.mockResolvedValue({
    vaUserId,
    brandId: "brand-1",
    creatorIds: [],
    error: null,
  });
}

function putReq(body: unknown) {
  return new NextRequest("http://localhost/api/admin/ultra/va-profile", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function patchReq(body: unknown) {
  return new NextRequest("http://localhost/api/admin/campaigns/camp-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const patchParams = { params: Promise.resolve({ id: "camp-1" }) };

/** Recursively collect every string key present anywhere in an object tree. */
function allKeys(value: unknown, acc: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((v) => allKeys(v, acc));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      acc.push(k);
      allKeys(v, acc);
    }
  }
  return acc;
}
const MONEY_RE = /pay|earn|payout|stripe|money|salary|wage|bonus|cpm|dollar|amount|token|revenue|cash/i;

beforeEach(() => {
  vi.clearAllMocks();
  adminOk();
  vaOk();
  checkVaCapacityMock.mockResolvedValue({
    ok: true,
    timeFeasible: true,
    phaseFeasible: true,
    usableMinutes: 480,
    requiredMinutes: 60,
  });
  checkRateLimitMock.mockResolvedValue({
    allowed: true,
    remaining: 4,
    retryAfterSec: 0,
  });
  notifyAdminsInAppMock.mockResolvedValue(undefined);
  // Default target VA seat exists.
  brandTeamFindFirst.mockResolvedValue({ id: "seat-1" });
  // $transaction runs the callback with a tx that proxies vaProfile.upsert.
  transactionMock.mockImplementation(async (fn: (tx: unknown) => unknown) =>
    fn({ vaProfile: { upsert: (...a: unknown[]) => vaProfileUpsert(...a) } }),
  );
});

// ════════════════════════════════════════════════════════════════════════════
// 1. VaProfile writer is ADMIN-ONLY (PUT)
// ════════════════════════════════════════════════════════════════════════════
describe("PUT /api/admin/ultra/va-profile — admin guard", () => {
  const validBody = {
    vaUserId: "va-1",
    timezone: "America/Los_Angeles",
    workingHours: { start: "09:00", end: "17:00", breaks: [] },
  };

  it("returns 403 for a non-admin and writes NOTHING", async () => {
    notAdmin403();
    const res = await vaProfilePUT(putReq(validBody));
    expect(res.status).toBe(403);
    expect(brandTeamFindFirst).not.toHaveBeenCalled();
    expect(vaProfileUpsert).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("returns 401 for an unauthenticated caller and writes NOTHING", async () => {
    unauthenticated401();
    const res = await vaProfilePUT(putReq(validBody));
    expect(res.status).toBe(401);
    expect(vaProfileUpsert).not.toHaveBeenCalled();
  });

  it("returns 404 (no write) when the target is NOT a VA staff seat", async () => {
    brandTeamFindFirst.mockResolvedValue(null);
    const res = await vaProfilePUT(putReq(validBody));
    expect(res.status).toBe(404);
    expect(vaProfileUpsert).not.toHaveBeenCalled();
  });
});

// ════════════════════════════════════════════════════════════════════════════
// 2. VaProfile writer persists the EXACT dispatch-contract JSON
// ════════════════════════════════════════════════════════════════════════════
describe("PUT /api/admin/ultra/va-profile — persisted shape", () => {
  it("upserts the exact workingHours JSON (scroll overrides included, breaks kept)", async () => {
    vaProfileUpsert.mockResolvedValue({
      timezone: "America/New_York",
      workingHours: {
        start: "08:00",
        end: "16:00",
        breaks: [{ start: "12:00", end: "12:30" }],
        prePostScrollMin: 15,
        postPostScrollMin: 7,
      },
    });
    const body = {
      vaUserId: "va-1",
      timezone: "America/New_York",
      workingHours: {
        start: "08:00",
        end: "16:00",
        breaks: [{ start: "12:00", end: "12:30" }],
        prePostScrollMin: 15,
        postPostScrollMin: 7,
      },
    };
    const res = await vaProfilePUT(putReq(body));
    expect(res.status).toBe(200);
    expect(vaProfileUpsert).toHaveBeenCalledTimes(1);

    const arg = vaProfileUpsert.mock.calls[0][0] as {
      where: { vaUserId: string };
      create: { vaUserId: string; timezone: string; workingHours: unknown };
      update: { timezone: string; workingHours: unknown };
    };
    expect(arg.where).toEqual({ vaUserId: "va-1" });
    const expectedJson = {
      start: "08:00",
      end: "16:00",
      breaks: [{ start: "12:00", end: "12:30" }],
      prePostScrollMin: 15,
      postPostScrollMin: 7,
    };
    expect(arg.create.timezone).toBe("America/New_York");
    expect(arg.create.workingHours).toEqual(expectedJson);
    expect(arg.update.workingHours).toEqual(expectedJson);
  });

  it("omits undefined scroll overrides entirely (never writes 0/null keys)", async () => {
    vaProfileUpsert.mockResolvedValue({
      timezone: "America/Los_Angeles",
      workingHours: { start: "09:00", end: "17:00", breaks: [] },
    });
    const res = await vaProfilePUT(
      putReq({
        vaUserId: "va-1",
        timezone: "America/Los_Angeles",
        workingHours: { start: "09:00", end: "17:00", breaks: [] },
      }),
    );
    expect(res.status).toBe(200);
    const wh = (vaProfileUpsert.mock.calls[0][0] as { create: { workingHours: Record<string, unknown> } })
      .create.workingHours;
    expect(wh).toEqual({ start: "09:00", end: "17:00", breaks: [] });
    expect("prePostScrollMin" in wh).toBe(false);
    expect("postPostScrollMin" in wh).toBe(false);
  });

  it("writes Prisma.DbNull (SQL NULL = default hours) when workingHours is null", async () => {
    vaProfileUpsert.mockResolvedValue({
      timezone: "America/Los_Angeles",
      workingHours: null,
    });
    const res = await vaProfilePUT(
      putReq({
        vaUserId: "va-1",
        timezone: "America/Los_Angeles",
        workingHours: null,
      }),
    );
    expect(res.status).toBe(200);
    const arg = vaProfileUpsert.mock.calls[0][0] as {
      create: { workingHours: unknown };
      update: { workingHours: unknown };
    };
    // DbNull, NOT JS null and NOT JsonNull — the ONLY legal fallback marker.
    expect(arg.create.workingHours).toBe(Prisma.DbNull);
    expect(arg.update.workingHours).toBe(Prisma.DbNull);
  });

  it("rejects (400, no write) a break that falls OUTSIDE the shift window", async () => {
    const res = await vaProfilePUT(
      putReq({
        vaUserId: "va-1",
        timezone: "America/Los_Angeles",
        // Break 08:00–08:30 is before the 09:00 shift start.
        workingHours: {
          start: "09:00",
          end: "17:00",
          breaks: [{ start: "08:00", end: "08:30" }],
        },
      }),
    );
    expect(res.status).toBe(400);
    expect(vaProfileUpsert).not.toHaveBeenCalled();
  });

  it("rejects (400, no write) start >= end", async () => {
    const res = await vaProfilePUT(
      putReq({
        vaUserId: "va-1",
        timezone: "America/Los_Angeles",
        workingHours: { start: "17:00", end: "09:00", breaks: [] },
      }),
    );
    expect(res.status).toBe(400);
    expect(vaProfileUpsert).not.toHaveBeenCalled();
  });

  it("rejects (400, no write) an invalid IANA timezone", async () => {
    const res = await vaProfilePUT(
      putReq({
        vaUserId: "va-1",
        timezone: "Mars/Olympus_Mons",
        workingHours: { start: "09:00", end: "17:00", breaks: [] },
      }),
    );
    expect(res.status).toBe(400);
    expect(vaProfileUpsert).not.toHaveBeenCalled();
  });

  it("rejects (400, no write) overlapping breaks", async () => {
    const res = await vaProfilePUT(
      putReq({
        vaUserId: "va-1",
        timezone: "America/Los_Angeles",
        workingHours: {
          start: "09:00",
          end: "17:00",
          breaks: [
            { start: "12:00", end: "13:00" },
            { start: "12:30", end: "13:30" },
          ],
        },
      }),
    );
    expect(res.status).toBe(400);
    expect(vaProfileUpsert).not.toHaveBeenCalled();
  });
});

// ════════════════════════════════════════════════════════════════════════════
// 3. Admin GET is admin-only + money-free
// ════════════════════════════════════════════════════════════════════════════
describe("GET /api/admin/ultra/va-profile", () => {
  it("returns 403 for a non-admin", async () => {
    notAdmin403();
    const req = new NextRequest(
      "http://localhost/api/admin/ultra/va-profile?vaUserId=va-1",
    );
    const res = await vaProfileAdminGET(req);
    expect(res.status).toBe(403);
  });

  it("returns 400 when vaUserId is missing", async () => {
    const req = new NextRequest("http://localhost/api/admin/ultra/va-profile");
    const res = await vaProfileAdminGET(req);
    expect(res.status).toBe(400);
  });

  it("returns profile + capacity, and the payload carries NO money fields", async () => {
    vaProfileFindUnique.mockResolvedValue({
      timezone: "America/Los_Angeles",
      workingHours: { start: "09:00", end: "17:00", breaks: [] },
    });
    const req = new NextRequest(
      "http://localhost/api/admin/ultra/va-profile?vaUserId=va-1",
    );
    const res = await vaProfileAdminGET(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.profile.timezone).toBe("America/Los_Angeles");
    // The capacity report is minutes-only; no pay fields anywhere.
    const leaked = allKeys(body).filter((k) => MONEY_RE.test(k));
    expect(leaked).toEqual([]);
  });
});

// ════════════════════════════════════════════════════════════════════════════
// 4. VA hours card (GET /api/va/profile) — VA-gated, money-free, read-only
// ════════════════════════════════════════════════════════════════════════════
describe("GET /api/va/profile — VA hours card", () => {
  it("returns 403 when the caller is not a VA", async () => {
    requireVaMock.mockResolvedValue({
      vaUserId: null,
      error: NextResponse.json({ error: "VA access required" }, { status: 403 }),
    });
    const res = await vaCardGET();
    expect(res.status).toBe(403);
  });

  it("exposes ONLY hours fields — no pay/earnings anywhere in the payload", async () => {
    vaProfileFindUnique.mockResolvedValue({
      timezone: "America/New_York",
      workingHours: {
        start: "08:00",
        end: "16:00",
        breaks: [{ start: "12:00", end: "12:30" }],
        prePostScrollMin: 15,
        postPostScrollMin: 7,
      },
    });
    const res = await vaCardGET();
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(Object.keys(body)).toEqual(["shift"]);
    expect(Object.keys(body.shift).sort()).toEqual(
      [
        "breaks",
        "end",
        "isDefault",
        "postPostScrollMin",
        "prePostScrollMin",
        "start",
        "timezone",
      ].sort(),
    );
    expect(body.shift.timezone).toBe("America/New_York");
    expect(body.shift.start).toBe("08:00");
    expect(body.shift.end).toBe("16:00");
    expect(body.shift.breaks).toEqual([{ start: "12:00", end: "12:30" }]);
    expect(body.shift.prePostScrollMin).toBe(15);
    expect(body.shift.postPostScrollMin).toBe(7);
    expect(body.shift.isDefault).toBe(false);

    const leaked = allKeys(body).filter((k) => MONEY_RE.test(k));
    expect(leaked).toEqual([]);
  });

  it("flags isDefault=true and shows 09:00–17:00 when the VA has no profile row", async () => {
    vaProfileFindUnique.mockResolvedValue(null);
    const res = await vaCardGET();
    const body = await res.json();
    expect(body.shift.isDefault).toBe(true);
    expect(body.shift.start).toBe("09:00");
    expect(body.shift.end).toBe("17:00");
    expect(body.shift.breaks).toEqual([]);
    expect(body.shift.prePostScrollMin).toBe(10);
    expect(body.shift.postPostScrollMin).toBe(5);
  });

  it("degrades a malformed present config to the default 09:00–17:00 shift", async () => {
    // Present-but-malformed workingHours: buildShiftProfile throws; the read-only
    // card must degrade to the default rather than 500.
    vaProfileFindUnique.mockResolvedValue({
      timezone: "America/Chicago",
      workingHours: { start: "invalid" },
    });
    const res = await vaCardGET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.shift.start).toBe("09:00");
    expect(body.shift.end).toBe("17:00");
    expect(body.shift.breaks).toEqual([]);
    expect(body.shift.timezone).toBe("America/Chicago");
  });

  it("flags isDefault=true for a malformed-and-degraded config (VA IS on fallback hours)", async () => {
    // The route's own contract: isDefault is true when the VA is on the fallback
    // default hours — "no explicit shift set, OR a malformed one we degraded past".
    // A malformed config was degraded to default here, so isDefault MUST be true.
    vaProfileFindUnique.mockResolvedValue({
      timezone: "America/Chicago",
      workingHours: { start: "invalid" },
    });
    const res = await vaCardGET();
    const body = await res.json();
    expect(body.shift.isDefault).toBe(true);
  });
});

// ════════════════════════════════════════════════════════════════════════════
// 5. VA "Request change" — notify-only, NEVER writes VaProfile
// ════════════════════════════════════════════════════════════════════════════
describe("POST /api/va/profile/request-change", () => {
  it("returns 401 when not a VA and does NOT notify", async () => {
    requireVaMock.mockResolvedValue({
      vaUserId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const req = new Request("http://localhost/api/va/profile/request-change", {
      method: "POST",
      body: JSON.stringify({ message: "later shift please" }),
    });
    const res = await requestChangePOST(req);
    expect(res.status).toBe(401);
    expect(notifyAdminsInAppMock).not.toHaveBeenCalled();
  });

  it("notifies admins and performs ZERO VaProfile mutation", async () => {
    userFindUnique.mockResolvedValue({ name: "Val VA", email: "val@x.com" });
    const req = new Request("http://localhost/api/va/profile/request-change", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "please move me to 10-6" }),
    });
    const res = await requestChangePOST(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    // The whole point of this endpoint: a notification, NOT a write.
    expect(notifyAdminsInAppMock).toHaveBeenCalledTimes(1);
    const notif = notifyAdminsInAppMock.mock.calls[0][0] as {
      type: string;
      body: string;
    };
    expect(notif.type).toBe("VA_SHIFT_CHANGE_REQUEST");
    expect(notif.body).toContain("Val VA");
    expect(notif.body).toContain("please move me to 10-6");

    // Assert NO VaProfile state machine / write of any kind.
    expect(vaProfileUpsert).not.toHaveBeenCalled();
    expect(vaProfileUpdate).not.toHaveBeenCalled();
    expect(vaProfileCreate).not.toHaveBeenCalled?.();
    expect(vaProfileCreate).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
  });

  it("returns 429 and does NOT notify when rate-limited", async () => {
    checkRateLimitMock.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfterSec: 300,
    });
    const req = new Request("http://localhost/api/va/profile/request-change", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "spam" }),
    });
    const res = await requestChangePOST(req);
    expect(res.status).toBe(429);
    expect(notifyAdminsInAppMock).not.toHaveBeenCalled();
    expect(vaProfileUpsert).not.toHaveBeenCalled();
  });
});

// ════════════════════════════════════════════════════════════════════════════
// 6. brandContactNote write — admin-guarded + scoped to brand-sponsored campaigns
// ════════════════════════════════════════════════════════════════════════════
describe("PATCH /api/admin/campaigns/[id] — brandContactNote", () => {
  const brandSponsored = {
    id: "camp-1",
    userId: "creator-1",
    brandId: "brand-1", // brand-sponsored (creator replica, not master)
    isMaster: false,
    name: "Brand Deal",
    viewBonuses: null,
    cpmRate: null,
    cpmTiers: null,
  };
  const nonBrand = {
    id: "camp-1",
    userId: "creator-1",
    brandId: null, // NOT brand-sponsored
    isMaster: false,
    name: "Solo Campaign",
    viewBonuses: null,
    cpmRate: null,
    cpmTiers: null,
  };

  it("returns 403 for a non-admin and does NOT update", async () => {
    notAdmin403();
    campaignFindUnique.mockResolvedValue(brandSponsored);
    const res = await adminCampaignPATCH(
      patchReq({ brandContactNote: "ping @ops in #brand-x" }),
      patchParams,
    );
    expect(res.status).toBe(403);
    expect(campaignUpdate).not.toHaveBeenCalled();
  });

  it("returns 401 for an unauthenticated caller and does NOT update", async () => {
    unauthenticated401();
    campaignFindUnique.mockResolvedValue(brandSponsored);
    const res = await adminCampaignPATCH(
      patchReq({ brandContactNote: "note" }),
      patchParams,
    );
    expect(res.status).toBe(401);
    expect(campaignUpdate).not.toHaveBeenCalled();
  });

  it("persists brandContactNote on a brand-sponsored campaign", async () => {
    campaignFindUnique.mockResolvedValue(brandSponsored);
    campaignUpdate.mockResolvedValue({});
    const res = await adminCampaignPATCH(
      patchReq({ brandContactNote: "DM @agency on Slack" }),
      patchParams,
    );
    expect(res.status).toBe(200);
    expect(campaignUpdate).toHaveBeenCalledTimes(1);
    const arg = campaignUpdate.mock.calls[0][0] as {
      where: { id: string };
      data: Record<string, unknown>;
    };
    expect(arg.where).toEqual({ id: "camp-1" });
    expect(arg.data.brandContactNote).toBe("DM @agency on Slack");
  });

  it("does NOT persist brandContactNote on a NON brand-sponsored campaign", async () => {
    // Contract: brandContactNote is meaningful ONLY for brand-sponsored campaigns
    // (brandId != null) and the write must be scoped to them server-side —
    // frontend gating (isBrandSponsored) is not a security boundary.
    campaignFindUnique.mockResolvedValue(nonBrand);
    campaignUpdate.mockResolvedValue({});
    const res = await adminCampaignPATCH(
      patchReq({ brandContactNote: "should be rejected/ignored" }),
      patchParams,
    );
    // Either reject outright (4xx) OR ignore the field — but it must NEVER persist.
    const persisted =
      campaignUpdate.mock.calls.length > 0 &&
      "brandContactNote" in
        (campaignUpdate.mock.calls[0][0] as { data: Record<string, unknown> }).data;
    expect(persisted).toBe(false);
  });
});
