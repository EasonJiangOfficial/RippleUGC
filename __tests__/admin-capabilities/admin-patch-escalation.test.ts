/**
 * THE SECOND ESCALATION DOOR — `PATCH /api/admin`.
 *
 * `POST /api/admin/admins` is the obvious grant screen and is full-admin-only
 * (see escalation-guard.test.ts). THIS handler is the other door: it writes
 * `adminRole`, and the button that calls it is wired into BOTH the Manage tab
 * AND the innocuous-looking STATS tab (`handleToggleAdminRole`). A scoped admin
 * who could reach it could make itself a full admin, and the whole model would
 * be decorative.
 *
 * `page:manage` therefore buys the SCREEN and nothing more:
 *   · adminRole  → a BARE `requireAdmin()`, full admin only, forever;
 *   · plan / trialDays → `manage.destructive` (a money decision);
 *   · onboardingCompleted / emailOnOpsAlerts → `page:manage` is enough.
 * And a refusal must WRITE NOTHING — asserted on the mutation, not the status.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const getServerSessionMock = vi.hoisted(() => vi.fn());
const prismaMock = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), update: vi.fn(), findFirst: vi.fn() },
}));

vi.mock("next-auth", () => ({
  getServerSession: (...a: unknown[]) => getServerSessionMock(...a),
}));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));

import { PATCH } from "@/app/api/admin/route";
import { ADMIN_GRANTS } from "@/lib/admin/surfaces";

function req(body: Record<string, unknown>) {
  return new Request("http://localhost/api/admin", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId: "victim", ...body }),
  }) as unknown as Parameters<typeof PATCH>[0];
}

/**
 * A scoped admin holding EVERY grant that exists. If even that cannot escalate,
 * no narrower grant can either.
 */
function scopedHoldingEverything() {
  getServerSessionMock.mockResolvedValue({ user: { id: "p1", adminRole: "USER" } });
  prismaMock.user.findUnique.mockImplementation(
    async (args: { select?: Record<string, boolean> }) => {
      if (args.select?.adminCapabilities) {
        return { adminRole: "USER", adminCapabilities: [...ADMIN_GRANTS] };
      }
      return { id: "victim", plan: "FREE", stripeSubscriptionId: null };
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.user.update.mockResolvedValue({ id: "victim" });
});

describe("adminRole is untouchable for a scoped admin", () => {
  it("cannot promote anyone, and writes NOTHING", async () => {
    scopedHoldingEverything();
    const res = await PATCH(req({ adminRole: "ADMIN" }));
    expect(res.status).toBe(403);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("cannot demote anyone either", async () => {
    scopedHoldingEverything();
    const res = await PATCH(req({ adminRole: "USER" }));
    expect(res.status).toBe(403);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });
});

describe("plan and trialDays are money decisions", () => {
  it("refused without manage.destructive, and writes NOTHING", async () => {
    getServerSessionMock.mockResolvedValue({ user: { id: "p1", adminRole: "USER" } });
    prismaMock.user.findUnique.mockImplementation(
      async (args: { select?: Record<string, boolean> }) =>
        args.select?.adminCapabilities
          ? { adminRole: "USER", adminCapabilities: ["page:manage"] }
          : { id: "victim", plan: "FREE", stripeSubscriptionId: null },
    );
    expect((await PATCH(req({ plan: "MAX" }))).status).toBe(403);
    expect((await PATCH(req({ trialDays: 30 }))).status).toBe(403);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it("allowed WITH manage.destructive", async () => {
    getServerSessionMock.mockResolvedValue({ user: { id: "p1", adminRole: "USER" } });
    prismaMock.user.findUnique.mockImplementation(
      async (args: { select?: Record<string, boolean> }) =>
        args.select?.adminCapabilities
          ? {
              adminRole: "USER",
              adminCapabilities: ["page:manage", "manage.destructive"],
            }
          : { id: "victim", plan: "FREE", stripeSubscriptionId: null },
    );
    const res = await PATCH(req({ plan: "MAX" }));
    expect(res.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalled();
  });
});

describe("the harmless half of the Manage tab still works on page:manage alone", () => {
  it("onboardingCompleted succeeds", async () => {
    getServerSessionMock.mockResolvedValue({ user: { id: "p1", adminRole: "USER" } });
    prismaMock.user.findUnique.mockImplementation(
      async (args: { select?: Record<string, boolean> }) =>
        args.select?.adminCapabilities
          ? { adminRole: "USER", adminCapabilities: ["page:manage"] }
          : { id: "victim", plan: "FREE", stripeSubscriptionId: null },
    );
    const res = await PATCH(req({ onboardingCompleted: true }));
    expect(res.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalled();
  });
});

describe("a full admin is completely unaffected", () => {
  it("still flips adminRole with zero extra queries on the auth path", async () => {
    getServerSessionMock.mockResolvedValue({ user: { id: "a1", adminRole: "ADMIN" } });
    prismaMock.user.findUnique.mockResolvedValue({
      id: "victim",
      plan: "FREE",
      stripeSubscriptionId: null,
    });
    const res = await PATCH(req({ adminRole: "ADMIN" }));
    expect(res.status).toBe(200);
    expect(prismaMock.user.update).toHaveBeenCalled();
    // The auth path never selected the grant column for a full admin.
    for (const call of prismaMock.user.findUnique.mock.calls) {
      expect(call[0].select).not.toHaveProperty("adminCapabilities");
    }
  });
});
