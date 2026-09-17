/**
 * PATCH/GET /api/admin/settings — the CREATOR roadmap override column.
 *
 * The creator roadmap authoring tab has no API of its own on purpose: its
 * overrides are one `Json` column on the `SiteSettings` singleton, so it reuses
 * this already-guarded route rather than adding a second admin auth surface to
 * get wrong. These tests pin the two things that buys us:
 *
 *   · a non-admin can neither read nor write it, and no write reaches the DB;
 *   · the SERVER, not the browser, is what sanitises the blob.
 */
import { ACCOUNTS_SURFACE_PATH } from "@/lib/accounts-surface";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const adminAuthMock = vi.hoisted(() => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
  /**
   * Owner 2026-08-27 ("pages as a higher level thing"): a shared admin route
   * now asks for ANY of several grants, and the settings handler resolves the
   * caller's grants once to decide which FIELDS it may write. Both route
   * through the same pass/fail decision this file already makes, so every
   * assertion below is unchanged — this is mock plumbing, not a relaxation.
   * `callerAdminGrants` → null means "full admin", i.e. nothing is stripped.
   */
  requireAdminAny: (...a: unknown[]) => adminAuthMock.requireAdmin(...a),
  callerAdminGrants: async () => null,
}));

const siteSettingsMock = vi.hoisted(() => ({
  getSiteSettings: vi.fn(),
  invalidateSettingsCache: vi.fn(),
}));
vi.mock("@/lib/site-settings", () => ({
  getSiteSettings: (...a: unknown[]) => siteSettingsMock.getSiteSettings(...a),
  invalidateSettingsCache: (...a: unknown[]) =>
    siteSettingsMock.invalidateSettingsCache(...a),
}));

vi.mock("@/lib/money", () => ({ toNum: (v: unknown) => Number(v) }));

const upsert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { siteSettings: { upsert } } }));

import { PATCH, GET } from "../route";

const asAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({ userId: "admin-1", error: null });
const asNonAdmin = () =>
  adminAuthMock.requireAdmin.mockResolvedValue({
    userId: null,
    error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  });

function patchReq(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/admin/settings", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function getReq(): NextRequest {
  return new NextRequest("http://localhost/api/admin/settings");
}

beforeEach(() => {
  adminAuthMock.requireAdmin.mockReset();
  siteSettingsMock.getSiteSettings.mockReset();
  siteSettingsMock.invalidateSettingsCache.mockReset();
  upsert.mockReset();
  upsert.mockImplementation(async (args: { update: Record<string, unknown> }) => ({
    id: "default",
    brandSeatPriceUsd: 49,
    creatorRoadmapOverrides: {},
    ...args.update,
  }));
});

describe("a non-admin is refused", () => {
  it("cannot write the creator roadmap overrides, and nothing reaches the DB", async () => {
    asNonAdmin();
    const res = await PATCH(
      patchReq({ creatorRoadmapOverrides: { steps: { campaign: { title: "Hijacked" } } } }),
    );
    expect(res.status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("cannot read them either", async () => {
    asNonAdmin();
    const res = await GET(getReq());
    expect(res.status).toBe(403);
    expect(siteSettingsMock.getSiteSettings).not.toHaveBeenCalled();
  });
});

describe("an admin edits the roadmap", () => {
  beforeEach(() => {
    // Nothing stored yet. UPDATED 2026-08-15: every write to this column now
    // declares the value it replaces, so these cases pass an empty baseline
    // that matches. They are unchanged in what they assert.
    siteSettingsMock.getSiteSettings.mockResolvedValue({ creatorRoadmapOverrides: {} });
  });

  it("persists a sparse blob and invalidates the settings cache", async () => {
    asAdmin();
    const res = await PATCH(
      patchReq({
        creatorRoadmapOverrides: {
          order: ["publish", "campaign"],
          steps: { campaign: { title: "Start your first campaign" } },
        },
        creatorRoadmapOverridesBaseline: {},
      }),
    );
    expect(res.status).toBe(200);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toEqual({
      order: ["publish", "campaign"],
      steps: { campaign: { title: "Start your first campaign" } },
    });
    // Without this the creator-facing read keeps serving the old copy for 30s.
    expect(siteSettingsMock.invalidateSettingsCache).toHaveBeenCalled();
  });

  it("an empty blob is the RESET, and it is stored as empty rather than ignored", async () => {
    asAdmin();
    await PATCH(
      patchReq({ creatorRoadmapOverrides: {}, creatorRoadmapOverridesBaseline: {} }),
    );
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toEqual({});
  });

  it("a PATCH that does not mention the column leaves it untouched", async () => {
    asAdmin();
    await PATCH(patchReq({ maintenanceMode: true }));
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toBeUndefined();
  });
});

/**
 * OPTIMISTIC CONCURRENCY. The blob is replaced whole (that is what makes a
 * missing key mean "reset"), so the server has to be told what the client
 * believed it was replacing. Without that, a save built from a FAILED read, or
 * from a tab opened an hour ago, silently destroys whatever is stored.
 */
describe("a whole-blob write must prove it read the blob it replaces", () => {
  const STORED = { steps: { campaign: { title: "Kick off your first campaign" } } };

  beforeEach(() => {
    asAdmin();
    siteSettingsMock.getSiteSettings.mockResolvedValue({
      creatorRoadmapOverrides: STORED,
    });
  });

  it("refuses a write that carries no baseline at all", async () => {
    const res = await PATCH(
      patchReq({ creatorRoadmapOverrides: { steps: { campaign: { title: "New" } } } }),
    );
    expect(res.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("refuses a STALE baseline with 409 and does not write", async () => {
    const res = await PATCH(
      patchReq({
        creatorRoadmapOverrides: { steps: { campaign: { title: "New" } } },
        // What a second admin's tab read before the first admin saved.
        creatorRoadmapOverridesBaseline: {},
      }),
    );
    expect(res.status).toBe(409);
    expect(upsert).not.toHaveBeenCalled();
    // The response carries the current value so the tab can show what it lost to.
    expect((await res.json()).current).toEqual(STORED);
  });

  it("accepts a MATCHING baseline", async () => {
    const res = await PATCH(
      patchReq({
        creatorRoadmapOverrides: { steps: { campaign: { title: "New" } } },
        creatorRoadmapOverridesBaseline: STORED,
      }),
    );
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toEqual({
      steps: { campaign: { title: "New" } },
    });
    // The baseline is a concurrency token, never a column.
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverridesBaseline).toBeUndefined();
  });

  it("compares MEANING, not byte order — key order and junk must not force a false conflict", async () => {
    const res = await PATCH(
      patchReq({
        creatorRoadmapOverrides: {},
        creatorRoadmapOverridesBaseline: {
          steps: { campaign: { title: "Kick off your first campaign", bogus: 1 } },
        },
      }),
    );
    expect(res.status).toBe(200);
  });

  it("RESET to empty is still expressible, with a matching baseline", async () => {
    const res = await PATCH(
      patchReq({ creatorRoadmapOverrides: {}, creatorRoadmapOverridesBaseline: STORED }),
    );
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toEqual({});
  });

  it("fails CLOSED when the current value cannot be read at all", async () => {
    // The same deploy-ordering window that makes the creator read degrade must
    // make the WRITE refuse: an unreadable current value means we cannot tell
    // an overwrite from a first write.
    siteSettingsMock.getSiteSettings.mockRejectedValue(new Error("P2022"));
    const res = await PATCH(
      patchReq({ creatorRoadmapOverrides: {}, creatorRoadmapOverridesBaseline: {} }),
    );
    expect(res.status).toBe(503);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("a PATCH of an UNRELATED setting needs no baseline and leaves the blob alone", async () => {
    // The settings PATCH is shared with every other admin surface. Saving the
    // Settings tab must not be dragged into this handshake, and must not touch
    // the roadmap column.
    const res = await PATCH(patchReq({ maintenanceMode: true }));
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toBeUndefined();
    expect(upsert.mock.calls[0][0].update.maintenanceMode).toBe(true);
  });
});

/**
 * FEATURE GATING is the one piece of BEHAVIOUR an admin can change, so unlike
 * the copy fields it is refused LOUDLY rather than sanitised quietly: an
 * admin who believes a feature is locked when it is not has been lied to.
 */
describe("feature gating is validated on write", () => {
  beforeEach(() => {
    asAdmin();
    siteSettingsMock.getSiteSettings.mockResolvedValue({ creatorRoadmapOverrides: {} });
  });

  it("accepts a safe gate", async () => {
    const res = await PATCH(
      patchReq({
        creatorRoadmapOverrides: { navRules: { "/tools": ["campaign"] } },
        creatorRoadmapOverridesBaseline: {},
      }),
    );
    expect(res.status).toBe(200);
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toEqual({
      navRules: { "/tools": ["campaign"] },
    });
  });

  it("refuses a configuration that would trap every creator, with a reason", async () => {
    const res = await PATCH(
      patchReq({
        // ⛳ MUST BE A GATEABLE ROUTE NAMING A LIVE STEP, OR THE WRONG GUARD
        // FIRES — and it has now failed that way twice. It used "/campaigns"
        // until 2026-08-27, when deal-creation routes became ungateable, so the
        // config was refused for reason "ungateable" before the cycle check ran.
        // The replacement gated the planner tab on the `plan` step — a true
        // self-gate at the time — but that step was deleted hours later (owner:
        // *"open planner shouldnt even be a step"*), so it started being refused
        // for "unknown-step" instead and again tested nothing about cycles.
        //
        // ACCOUNTS_SURFACE_PATH is gateable AND is the `accounts` step's own
        // href, so gating it on `accounts` is a self-loop built out of two facts
        // the product cannot quietly drop: the accounts modal is the one place a
        // creator can connect an account, and that is what the step asks for.
        creatorRoadmapOverrides: {
          navRules: { [ACCOUNTS_SURFACE_PATH]: ["accounts"] },
        },
        creatorRoadmapOverridesBaseline: {},
      }),
    );
    expect(res.status).toBe(422);
    expect(upsert).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.violations.map((v: { reason: string }) => v.reason)).toContain("cycle");
    // A reason an admin can act on, not a code.
    expect(typeof body.violations[0].detail).toBe("string");
  });

  it("refuses gating an escape hatch", async () => {
    const res = await PATCH(
      patchReq({
        // ⛳ "plan" → "accounts". The named step must be a LIVE one, otherwise
        // this case passes on the unknown-step guard and stops proving anything
        // about escape hatches. ("plan" was deleted 2026-08-27.)
        creatorRoadmapOverrides: { navRules: { "/settings": ["accounts"] } },
        creatorRoadmapOverridesBaseline: {},
      }),
    );
    expect(res.status).toBe(422);
    expect(upsert).not.toHaveBeenCalled();
    // …and for the ESCAPE-HATCH reason, not incidentally.
    const body = await res.json();
    expect(body.violations.map((v: { reason: string }) => v.reason)).toContain("ungateable");
  });

  it("refuses an unknown step id", async () => {
    const res = await PATCH(
      patchReq({
        creatorRoadmapOverrides: { navRules: { "/finances": ["ship-it"] } },
        creatorRoadmapOverridesBaseline: {},
      }),
    );
    expect(res.status).toBe(422);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("a step href moved in the SAME save can turn a safe gate into a cycle", async () => {
    // The publish step normally links to the composer. Repoint it at /finances
    // and gate /finances on publish, and publish can never be done. Validating
    // against the code hrefs would have waved this through.
    const res = await PATCH(
      patchReq({
        creatorRoadmapOverrides: {
          steps: { publish: { href: "/finances" } },
          navRules: { "/finances": ["publish"] },
        },
        creatorRoadmapOverridesBaseline: {},
      }),
    );
    expect(res.status).toBe(422);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("a FAILED read still cannot erase the gating config", async () => {
    siteSettingsMock.getSiteSettings.mockRejectedValue(new Error("P2022"));
    const res = await PATCH(
      patchReq({
        creatorRoadmapOverrides: { navRules: { "/editing": ["campaign"] } },
        creatorRoadmapOverridesBaseline: {},
      }),
    );
    expect(res.status).toBe(503);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("a STALE tab cannot wipe gating another admin just saved", async () => {
    siteSettingsMock.getSiteSettings.mockResolvedValue({
      creatorRoadmapOverrides: { navRules: { "/finances": [] } },
    });
    const res = await PATCH(
      patchReq({
        creatorRoadmapOverrides: { navRules: { "/tools": ["campaign"] } },
        creatorRoadmapOverridesBaseline: {},
      }),
    );
    expect(res.status).toBe(409);
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("the server sanitises the blob, not the browser", () => {
  beforeEach(() => {
    // UPDATED 2026-08-15 for the baseline handshake — see the concurrency
    // suite above. Nothing stored, so an empty baseline matches.
    siteSettingsMock.getSiteSettings.mockResolvedValue({ creatorRoadmapOverrides: {} });
  });

  it("strips a javascript: href, a completed flag and unknown keys", async () => {
    asAdmin();
    await PATCH(
      patchReq({
        creatorRoadmapOverrides: {
          steps: {
            campaign: {
              title: "Renamed",
              href: "javascript:alert(1)",
              completed: true,
              navRules: ["/finances"],
            },
          },
        },
        creatorRoadmapOverridesBaseline: {},
      }),
    );
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toEqual({
      steps: { campaign: { title: "Renamed" } },
    });
  });

  it("cannot store `optional: false`, so no PATCH can disarm the Discord fail-open", async () => {
    asAdmin();
    await PATCH(
      patchReq({
        creatorRoadmapOverrides: { steps: { discord: { optional: false, hidden: false } } },
        creatorRoadmapOverridesBaseline: {},
      }),
    );
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toEqual({});
  });

  it("a junk value is stored as an empty blob, never raw", async () => {
    asAdmin();
    await PATCH(
      patchReq({
        creatorRoadmapOverrides: "not an object",
        creatorRoadmapOverridesBaseline: {},
      }),
    );
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toEqual({});
  });

  it("drops a leftover per-step lessonId and keeps welcomeLessonId", async () => {
    asAdmin();
    await PATCH(
      patchReq({
        creatorRoadmapOverrides: {
          welcomeLessonId: "clxwelcome1",
          steps: { accounts: { lessonId: "clx123abc" } },
        },
        creatorRoadmapOverridesBaseline: {},
      }),
    );
    expect(upsert.mock.calls[0][0].update.creatorRoadmapOverrides).toEqual({
      welcomeLessonId: "clxwelcome1",
    });
  });
});
