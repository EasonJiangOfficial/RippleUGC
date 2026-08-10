/**
 * app/api/admin/campaigns/[id]/connected-accounts — the ADMIN route's own
 * guarantees, on top of the scope test's (which pins the DRIVER).
 *
 * WHAT WOULD SHIP WITHOUT THIS FILE:
 *   1. A route that reached the driver before checking admin — the 403 would
 *      still be returned, but a database read (and its timing) would already
 *      have happened for an anonymous caller.
 *   2. A route wired to `requireSession` instead of `requireAdmin`. Both
 *      "work". The difference only shows up while an admin is impersonating a
 *      creator: `requireSession` resolves the EFFECTIVE user, so the audit row
 *      would name the CREATOR as the admin who bound the account, and a plain
 *      creator session would reach an admin-only power. This is the escalation
 *      the brief names, and it is invisible in every non-impersonated test.
 *   3. A refusal mapped to the wrong status — NOT_BOOSTED as a 400 reads as
 *      "you sent bad JSON" when the truth is "boost the campaign first".
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const requireAdminMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

// The driver is mocked: its scope behaviour is proven in admin-connect-scope.test.ts.
// Here we assert the ROUTE's wiring — who may reach it, and with WHOSE id.
const driver = vi.hoisted(() => ({
  connect: vi.fn(),
  resolveMode: vi.fn(),
  list: vi.fn(),
}));
vi.mock("@/lib/connected-account/admin-connect", () => ({
  adminConnectAccountToCampaign: (...a: unknown[]) => driver.connect(...a),
  resolveCampaignConnectMode: (...a: unknown[]) => driver.resolveMode(...a),
  listAdminConnections: (...a: unknown[]) => driver.list(...a),
}));

import { NextResponse } from "next/server";
import { GET, POST } from "@/app/api/admin/campaigns/[id]/connected-accounts/route";

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (body: unknown) =>
  new Request("http://localhost/api/admin/campaigns/c1/connected-accounts", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  vi.clearAllMocks();
  requireAdminMock.mockResolvedValue({ userId: "admin_1", error: null });
  driver.resolveMode.mockResolvedValue({
    mode: "ADMIN_CONTROLLED",
    determined: true,
    unavailable: false,
    campaign: { id: "c1", userId: "creator_1" },
  });
  driver.list.mockResolvedValue([]);
  driver.connect.mockResolvedValue({
    ok: true,
    account: { id: "a1", platform: "INSTAGRAM", username: "x", campaignId: "c1" },
    attributionId: "aac_1",
  });
});

describe("authorisation — a creator cannot escalate into this path", () => {
  it("⛔ a NON-admin is rejected BEFORE the driver is touched", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await POST(post({ accountId: "a1" }), params("c1"));
    expect(res.status).toBe(403);
    expect(driver.connect).not.toHaveBeenCalled();
  });

  it("⛔ an unauthenticated caller is rejected before the driver", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    expect((await POST(post({ accountId: "a1" }), params("c1"))).status).toBe(401);
    expect((await GET(undefined as never, params("c1"))).status).toBe(401);
    expect(driver.connect).not.toHaveBeenCalled();
    expect(driver.resolveMode).not.toHaveBeenCalled();
  });

  it("⛔ the ATTRIBUTED actor is requireAdmin's id — never an effective/act-as one", async () => {
    // requireAdmin is the guard that does NOT resolve an impersonation swap
    // (lib/admin/effective-user.ts says so explicitly). Asserting the id the
    // route forwards is what pins that: if someone re-wires this to
    // requireSession, `adminUserId` becomes the impersonated creator and this
    // test is the only thing that notices.
    requireAdminMock.mockResolvedValue({ userId: "real_admin", error: null });
    await POST(post({ accountId: "a1" }), params("c1"));
    expect(driver.connect).toHaveBeenCalledWith(
      expect.objectContaining({ adminUserId: "real_admin" }),
    );
  });

  it("the route imports the ADMIN guard, not the session guard", async () => {
    // A structural backstop for the same claim, asserted on the CALL rather
    // than on a leftover import: the module under test invoked requireAdmin.
    await GET(undefined as never, params("c1"));
    expect(requireAdminMock).toHaveBeenCalled();
  });
});

describe("refusals map to statuses that mean something", () => {
  it.each([
    ["NOT_BOOSTED", 409],
    ["CAMPAIGN_NOT_FOUND", 404],
    ["ACCOUNT_NOT_FOUND", 404],
    ["ACCOUNT_DISCONNECTED", 409],
    ["PLATFORM_SLOT_TAKEN", 409],
  ])("%s → %i", async (reason, status) => {
    driver.connect.mockResolvedValue({ ok: false, reason, message: "nope" });
    const res = await POST(post({ accountId: "a1" }), params("c1"));
    expect(res.status).toBe(status);
    expect((await res.json()).reason).toBe(reason);
  });

  it("a malformed body is a 400 and never reaches the driver", async () => {
    const res = await POST(post({ accountId: "" }), params("c1"));
    expect(res.status).toBe(400);
    expect(driver.connect).not.toHaveBeenCalled();
  });
});

describe("GET surfaces a STALE admin connection instead of hiding it", () => {
  it("campaign still boosted + live rows → not stale", async () => {
    driver.list.mockResolvedValue([
      { id: "x", connectedAccountId: "a1", detachedAt: null },
    ]);
    const body = await (await GET(undefined as never, params("c1"))).json();
    expect(body.hasStaleAdminConnections).toBe(false);
    expect(body.connectMode).toBe("ADMIN_CONTROLLED");
  });

  it("⛔ campaign NO LONGER boosted + a live admin-bound row → STALE, reported", async () => {
    // The un-boost case. The account is NOT auto-detached (that would stop a
    // live campaign publishing, silently, on a schedule) — so the only
    // acceptable alternative to silence is that an operator can SEE it.
    driver.resolveMode.mockResolvedValue({
      mode: "CREATOR_CONNECTED",
      determined: true,
      unavailable: false,
      campaign: { id: "c1", userId: "creator_1" },
    });
    driver.list.mockResolvedValue([
      { id: "x", connectedAccountId: "a1", detachedAt: null },
    ]);
    const body = await (await GET(undefined as never, params("c1"))).json();
    expect(body.hasStaleAdminConnections).toBe(true);
  });

  it("an ALREADY-DETACHED row on an un-boosted campaign is not stale", async () => {
    driver.resolveMode.mockResolvedValue({
      mode: "CREATOR_CONNECTED",
      determined: true,
      unavailable: false,
      campaign: null,
    });
    driver.list.mockResolvedValue([
      { id: "x", connectedAccountId: "a1", detachedAt: new Date() },
    ]);
    const body = await (await GET(undefined as never, params("c1"))).json();
    expect(body.hasStaleAdminConnections).toBe(false);
  });

  it("reports `determined:false` when the mode is a fail-closed fallback", async () => {
    driver.resolveMode.mockResolvedValue({
      mode: "CREATOR_CONNECTED",
      determined: false,
      unavailable: true,
      campaign: null,
    });
    const body = await (await GET(undefined as never, params("c1"))).json();
    expect(body.determined).toBe(false);
    expect(body.unavailable).toBe(true);
    expect(body.connectMode).toBe("CREATOR_CONNECTED");
  });
});
