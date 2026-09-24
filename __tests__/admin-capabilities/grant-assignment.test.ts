/**
 * ═══ IS THE GRANT ON EACH ROUTE THE RIGHT ONE? ═════════════════════════════
 *
 * `route-guard-map.test.ts` proves a route names the grant the checked-in map
 * says it names. That is a consistency check, and it was GREEN while every one
 * of the holes below was live — a map that matches itself cannot tell you the
 * classification is wrong.
 *
 * So this file asserts the ASSIGNMENT, behaviourally: a scoped admin holding
 * ONLY the read grant for a surface calls the real handler and is REFUSED,
 * with nothing written. Each `describe` names the hole it closes.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";

const getServerSessionMock = vi.fn();
const userFindUnique = vi.fn();
const userUpdate = vi.fn();
const userDelete = vi.fn();

vi.mock("next-auth", () => ({
  getServerSession: (...a: unknown[]) => getServerSessionMock(...a),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...a: unknown[]) => userFindUnique(...a),
      update: (...a: unknown[]) => userUpdate(...a),
      delete: (...a: unknown[]) => userDelete(...a),
      findMany: () => Promise.resolve([]),
      count: () => Promise.resolve(0),
    },
  },
}));

import { POST as approveProposal } from "@/app/api/admin/escrow/proposals/[proposalId]/approve/route";
import { POST as rejectProposal } from "@/app/api/admin/escrow/proposals/[proposalId]/reject/route";
import { PATCH as patchEscrowBrand } from "@/app/api/admin/escrow/[brandId]/route";
import { POST as settleWithdrawal } from "@/app/api/admin/editor-withdrawals/route";
import { POST as sendEditorPayout } from "@/app/api/admin/editor-earnings/route";
import { POST as startImpersonation } from "@/app/api/admin/impersonate/route";
import { DELETE as deleteUser } from "@/app/api/admin/users/route";
import { PATCH as patchAdminUser } from "@/app/api/admin/route";
import { postManualCreditAdjustment } from "@/lib/credits/adjust";
import {
  ADMIN_GRANTS,
  CONTENT_PRESET,
  RETIRED_ADMIN_GRANTS,
  isAdminGrant,
  sanitizeGrants,
  type AdminGrant,
} from "@/lib/admin/surfaces";
import { filterUnreadableSettings } from "@/lib/admin/settings-permissions";
import { visibleAdminSections } from "@/lib/admin/admin-navigation";
import { PORTFOLIO_BUILDER_ENABLED } from "@/lib/portfolio/builder-enabled";

const ROOT = process.cwd();

/** Sign in as a SCOPED admin holding exactly `held` (sanitised as stored). */
function scopedAdmin(held: readonly string[]) {
  getServerSessionMock.mockResolvedValue({
    user: { id: "partner-1", adminRole: "USER" },
  });
  userFindUnique.mockResolvedValue({
    adminRole: "USER",
    adminCapabilities: sanitizeGrants([...held]),
  });
}

function jsonReq(url: string, method: string, body?: unknown) {
  return new Request(url, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  }) as never;
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ─── HOLE 1 ──────────────────────────────────────────────────────────────────

describe("hole 1 — a READ grant must not EXECUTE an escrow proposal", () => {
  const cases = [
    ["approve", approveProposal],
    ["reject", rejectProposal],
  ] as const;

  it.each(cases)(
    "%s: page:escrow alone is refused — it is the second half of the two-man rule",
    async (name, handler) => {
      scopedAdmin(["page:escrow"]);
      const res = await handler(
        jsonReq(`http://t/api/admin/escrow/proposals/p1/${name}`, "POST"),
        { params: Promise.resolve({ proposalId: "p1" }) },
      );
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ need: ["escrow.adjust"] });
    },
  );

  it.each(cases)("%s: escrow.adjust is what unlocks it", async (name, handler) => {
    scopedAdmin(["page:escrow", "escrow.adjust"]);
    const res = await handler(
      jsonReq(`http://t/api/admin/escrow/proposals/p1/${name}`, "POST"),
      { params: Promise.resolve({ proposalId: "p1" }) },
    );
    // Past the gate. The proposal does not exist in this mocked world, so the
    // handler's own 404 is the proof it got through authorization.
    expect(res.status).not.toBe(403);
  });
});

// ─── HOLE 2 ──────────────────────────────────────────────────────────────────

describe("hole 2 — page:escrow must not turn escrow OFF for a brand", () => {
  it("PATCH escrowEnabled is refused on the read grant, and writes nothing", async () => {
    scopedAdmin(["page:escrow"]);
    const res = await patchEscrowBrand(
      jsonReq("http://t/api/admin/escrow/b1", "PATCH", { escrowEnabled: false }),
      { params: Promise.resolve({ brandId: "b1" }) },
    );
    expect(res.status).toBe(403);
    expect(userUpdate).not.toHaveBeenCalled();
  });
});

// ─── HOLE 3 ──────────────────────────────────────────────────────────────────

describe("hole 3 — a scoped admin must not book credits to itself", () => {
  /** A prisma stand-in; the self-target guard runs before anything else. */
  const clientWith = (adminRole: string | null) =>
    ({
      user: {
        findUnique: async () => (adminRole === null ? null : { adminRole }),
      },
    }) as never;

  const input = {
    userId: "partner-1",
    adminUserId: "partner-1",
    amountCredits: 5000,
    reason: "self",
    clientRef: "ref-self-target-1",
    confirmed: true,
  };

  it("refuses when the target IS the acting scoped admin", async () => {
    const res = await postManualCreditAdjustment(input, clientWith("USER"));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.refusal).toBe("SELF_TARGET_NOT_PERMITTED");
  });

  it("fails CLOSED when the acting admin's row cannot be read", async () => {
    const res = await postManualCreditAdjustment(input, clientWith(null));
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.refusal).toBe("SELF_TARGET_NOT_PERMITTED");
  });

  it("a FULL admin adjusting its own balance is still allowed through — DOCUMENTED", async () => {
    // The decision: allow the full admin, refuse the scoped one. A full admin
    // can already set their own plan to ADMIN (unlimited credits), so refusing
    // here buys nothing; the escalation being closed is the delegated grant.
    // Getting PAST this guard is what is asserted: the call reaches the
    // ordinary per-adjustment ceiling, which it could only reach if both the
    // self-target and full-admin holdability checks let it through.
    const res = await postManualCreditAdjustment(
      { ...input, amountCredits: 5000.5 },
      clientWith("ADMIN"),
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.refusal).not.toBe("SELF_TARGET_NOT_PERMITTED");
    expect(res.refusal).toBe("OVER_MAX");
  });
});

// ─── HOLE 4 ──────────────────────────────────────────────────────────────────

describe("hole 4 — manage.destructive must not delete a FULL admin", () => {
  /** admin-auth reads the CALLER's row; the handler reads the TARGET's. */
  function sessionAndTarget(targetAdminRole: string) {
    getServerSessionMock.mockResolvedValue({
      user: { id: "partner-1", adminRole: "USER" },
    });
    userFindUnique.mockImplementation((args: { where: { id: string } }) =>
      Promise.resolve(
        args.where.id === "partner-1"
          ? {
              adminRole: "USER",
              adminCapabilities: sanitizeGrants([
                "page:manage",
                "manage.destructive",
              ]),
            }
          : { id: args.where.id, adminRole: targetAdminRole },
      ),
    );
  }

  it("refuses, so the grant screen can never be locked shut", async () => {
    sessionAndTarget("ADMIN");
    const res = await deleteUser(
      jsonReq("http://t/api/admin/users?id=owner-1", "DELETE"),
    );
    expect(res.status).toBe(403);
    expect(userDelete).not.toHaveBeenCalled();
  });

  it("an ordinary target is unaffected — this is not a blanket delete ban", async () => {
    sessionAndTarget("USER");
    const res = await deleteUser(
      jsonReq("http://t/api/admin/users?id=creator-1", "DELETE"),
    );
    expect(res.status).not.toBe(403);
  });
});

// ─── HOLE 5 ──────────────────────────────────────────────────────────────────

describe('hole 5 — manage.destructive must not hand out plan: "ADMIN"', () => {
  it("is refused for ANYONE, not merely for the caller's own row", async () => {
    for (const target of ["partner-1", "someone-else"]) {
      scopedAdmin(["page:manage", "manage.destructive"]);
      const res = await patchAdminUser(
        jsonReq("http://t/api/admin", "PATCH", { userId: target, plan: "ADMIN" }),
      );
      expect(res.status, target).toBe(403);
      expect(userUpdate).not.toHaveBeenCalled();
    }
  });

  it("a comp to a real billing tier still works — the fix is narrow", async () => {
    scopedAdmin(["page:manage", "manage.destructive"]);
    userFindUnique.mockResolvedValue({
      adminRole: "USER",
      adminCapabilities: sanitizeGrants(["page:manage", "manage.destructive"]),
      id: "u1",
      plan: "LITE",
      stripeSubscriptionId: null,
    });
    const res = await patchAdminUser(
      jsonReq("http://t/api/admin", "PATCH", { userId: "u1", plan: "PRO" }),
    );
    expect(res.status).not.toBe(403);
  });
});

// ─── HOLE 6 ──────────────────────────────────────────────────────────────────

describe("hole 6 — page:editors must not pay an editor", () => {
  it("SETTLE on a withdrawal request is refused without editors.payout", async () => {
    scopedAdmin(["page:editors"]);
    const res = await settleWithdrawal(
      jsonReq("http://t/api/admin/editor-withdrawals", "POST", {
        requestId: "w1",
        action: "SETTLE",
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ need: ["editors.payout"] });
  });

  it("sending an editor payout down a rail is refused too", async () => {
    scopedAdmin(["page:editors"]);
    const res = await sendEditorPayout(
      jsonReq("http://t/api/admin/editor-earnings", "POST", {
        earningId: "e1",
        rail: "PAYPAL",
        email: "e@x.com",
        name: "E",
      }),
    );
    expect(res.status).toBe(403);
  });

  it("editors.payout is a real, sensitive, page-anchored grant", () => {
    expect(ADMIN_GRANTS).toContain("editors.payout" as AdminGrant);
    // An orphan action is dropped: the page grant stays the higher-level switch.
    expect(sanitizeGrants(["editors.payout"])).toEqual([]);
  });
});

// ─── HOLE 7 ──────────────────────────────────────────────────────────────────

describe("hole 7 — page:stats must not hand over the Manage-tab dataset", () => {
  it("the GET gates allUsers on page:manage, not on page:stats", () => {
    const src = fs.readFileSync(path.join(ROOT, "app/api/admin/route.ts"), "utf8");
    // The response key must be conditional, and the condition must be the
    // caller's OWN grants — a full admin (null) plus an explicit page:manage.
    expect(src).toContain("const callerGrants = await callerAdminGrants();");
    expect(src).toContain(
      'callerGrants === null || callerGrants.includes("page:manage")',
    );
    expect(src).toMatch(/allUsers: canSeeAllUsers\s*\n?\s*\?/);
  });

  it("the predicate itself: stats-only sees nothing, manage sees the list", () => {
    const canSee = (grants: AdminGrant[] | null) =>
      grants === null || grants.includes("page:manage");
    expect(canSee(sanitizeGrants(["page:stats"]))).toBe(false);
    expect(canSee(sanitizeGrants(["page:stats", "page:manage"]))).toBe(true);
    expect(canSee(null)).toBe(true); // full admin — response shape unchanged
  });
});

// ─── HOLE 8 ──────────────────────────────────────────────────────────────────

describe("hole 8 — settings READS are field-filtered, like settings writes", () => {
  const ROW = {
    id: "1",
    opsAlertEmails: "ops@ripple.test",
    payoutLaunchAllowlist: "a@b.test",
    brandSeatPriceUsd: 49,
    partnerCallBookingUrl: "https://cal.test/x",
    brandCalendlyUrl: "https://cal.test/y",
    maintenanceMode: true,
    maxFreeRefreshes: 3,
    creatorRoadmapOverrides: { a: true },
    costOverrides: { x: 1 },
  };

  it("the shipped Content preset cannot read the sensitive fields", () => {
    const seen = filterUnreadableSettings(ROW, sanitizeGrants([...CONTENT_PRESET]));
    for (const leaked of [
      "opsAlertEmails",
      "payoutLaunchAllowlist",
      "brandSeatPriceUsd",
      "partnerCallBookingUrl",
      "brandCalendlyUrl",
      "maintenanceMode",
      "maxFreeRefreshes",
    ]) {
      expect(seen, leaked).not.toHaveProperty(leaked);
    }
    // It KEEPS what it legitimately holds, or the roadmap tab breaks.
    expect(seen.creatorRoadmapOverrides).toEqual({ a: true });
    // Unclassified keys pass through, same policy as the write path.
    expect(seen.costOverrides).toEqual({ x: 1 });
  });

  it("settings.ops / settings.security see exactly their own fields", () => {
    const ops = filterUnreadableSettings(
      ROW,
      sanitizeGrants(["page:settings", "settings.ops"]),
    );
    expect(ops.maxFreeRefreshes).toBe(3);
    expect(ops).not.toHaveProperty("opsAlertEmails");

    const sec = filterUnreadableSettings(
      ROW,
      sanitizeGrants(["page:settings", "settings.security"]),
    );
    expect(sec.opsAlertEmails).toBe("ops@ripple.test");
    expect(sec).not.toHaveProperty("payoutLaunchAllowlist");
  });

  it("a FULL admin's row is byte-for-byte unchanged", () => {
    expect(filterUnreadableSettings(ROW, null)).toEqual(ROW);
  });
});

// ─── HOLE 9 ──────────────────────────────────────────────────────────────────

describe("hole 9 — impersonation is full-admin-only, and the grant is retired", () => {
  it("a scoped admin holding the retired string reaches nothing", async () => {
    scopedAdmin(["page:manage", "manage.credits"]);
    userFindUnique.mockResolvedValue({
      adminRole: "USER",
      // The raw stored value, retired string included.
      adminCapabilities: ["page:manage", "manage.impersonate"],
    });
    const res = await startImpersonation(
      jsonReq("http://t/api/admin/impersonate", "POST", { userId: "victim-1" }),
    );
    expect(res.status).toBe(403);
  });

  it("the string is tombstoned, not renamed and not reused", () => {
    expect(RETIRED_ADMIN_GRANTS).toContain("manage.impersonate");
    expect(isAdminGrant("manage.impersonate")).toBe(false);
    expect(sanitizeGrants(["page:manage", "manage.impersonate"])).toEqual([
      "page:manage",
    ]);
  });
});

// ─── HOLE 10 ─────────────────────────────────────────────────────────────────

describe("hole 10 — the retired Portfolio Builder tab is off the tab bar", () => {
  it("the nav entry is behind the kill switch, which is currently off", () => {
    const src = fs.readFileSync(path.join(ROOT, "app/admin/page.tsx"), "utf8");
    expect(PORTFOLIO_BUILDER_ENABLED).toBe(false);
    expect(src).toContain("visibleAdminSections(allowedTabs ?? ADMIN_TABS, PORTFOLIO_BUILDER_ENABLED)");
    expect(visibleAdminSections(["portfolio-builder"], PORTFOLIO_BUILDER_ENABLED)).toEqual([]);
    expect(visibleAdminSections(["portfolio-builder"], true)[0]?.tabs[0]?.id).toBe("portfolio-builder");
  });
});
