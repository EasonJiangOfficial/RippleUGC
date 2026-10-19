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
const probeMock = vi.hoisted(() => vi.fn());
const saveCrosspostMock = vi.hoisted(() => vi.fn());
const saveScrapeSourceMock = vi.hoisted(() => vi.fn());
const analyticsMock = vi.hoisted(() => ({ verify: vi.fn(), revoke: vi.fn(), list: vi.fn() }));
vi.mock("@/lib/connected-account/analytics-account-link", () => ({
  AnalyticsLinkError: class AnalyticsLinkError extends Error { constructor(readonly reason: string, message: string) { super(message); } },
  verifyAnalyticsAccountLink: (...a: unknown[]) => analyticsMock.verify(...a),
  revokeAnalyticsAccountLink: (...a: unknown[]) => analyticsMock.revoke(...a),
  listAnalyticsAccountLinks: (...a: unknown[]) => analyticsMock.list(...a),
}));
vi.mock("@/lib/connected-account/boosted-facebook-crosspost", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/connected-account/boosted-facebook-crosspost")>(),
  saveBoostedFacebookCrosspost: saveCrosspostMock,
}));
vi.mock("@/lib/connected-account/boosted-facebook-scrape-source", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/connected-account/boosted-facebook-scrape-source")>(),
  saveBoostedFacebookScrapeSource: saveScrapeSourceMock,
}));
vi.mock("@/lib/connected-account/boosted-readability", () => ({ probeBoostedReadability: probeMock }));
vi.mock("@/lib/admin-auth", () => ({
  requireAdmin: (...a: unknown[]) => requireAdminMock(...a),
}));

// The driver is mocked: its scope behaviour is proven in admin-connect-scope.test.ts
// and admin-connect.test.ts. Here we assert the ROUTE's wiring — who may reach
// it, and with WHOSE id.
const driver = vi.hoisted(() => ({
  connect: vi.fn(),
  attachPartner: vi.fn(),
  detach: vi.fn(),
  resolveMode: vi.fn(),
  list: vi.fn(),
}));
vi.mock("@/lib/connected-account/admin-connect", () => ({
  adminConnectAccountToCampaign: (...a: unknown[]) => driver.connect(...a),
  adminAttachPartnerHandle: (...a: unknown[]) => driver.attachPartner(...a),
  adminDetachAccountFromCampaign: (...a: unknown[]) => driver.detach(...a),
  resolveCampaignConnectMode: (...a: unknown[]) => driver.resolveMode(...a),
  listAdminConnections: (...a: unknown[]) => driver.list(...a),
  PARTNER_HANDLE_PLATFORMS: ["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK", "SNAPCHAT"],
}));

// GET now also loads campaign identity + the owner's connected accounts via a
// PLAIN prisma query (deliberately separate from the mocked driver above — see
// the route's `loadCampaignAndCreatorAccounts` docblock for why).
const prismaMock = vi.hoisted(() => ({
  campaignFindUnique: vi.fn(),
  accountFindMany: vi.fn(),
  queryRaw: vi.fn(),
  accountFindFirst: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    campaign: { findUnique: (...a: unknown[]) => prismaMock.campaignFindUnique(...a) },
    connectedAccount: { findMany: (...a: unknown[]) => prismaMock.accountFindMany(...a), findFirst: (...a: unknown[]) => prismaMock.accountFindFirst(...a) },
    $queryRaw: (...a: unknown[]) => prismaMock.queryRaw(...a),
  },
}));

import { NextResponse } from "next/server";
import { GET, POST, DELETE, PATCH } from "@/app/api/admin/campaigns/[id]/connected-accounts/route";

const params = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (body: unknown) =>
  new Request("http://localhost/api/admin/campaigns/c1/connected-accounts", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
const del = (body: unknown) =>
  new Request("http://localhost/api/admin/campaigns/c1/connected-accounts", {
    method: "DELETE",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });

describe("PATCH Instagram Facebook default", () => {
  it("requires admin before saving", async () => {
    requireAdminMock.mockResolvedValue({ error: NextResponse.json({ error: "No" }, { status: 403 }) });
    expect((await PATCH(post({ connectedAccountId: "ig1", boostedFacebookCrosspost: true }), params("c1"))).status).toBe(403);
    expect(saveCrosspostMock).not.toHaveBeenCalled();
  });
  it.each([true, false])("saves an explicit %s choice within the route campaign", async boostedFacebookCrosspost => {
    saveCrosspostMock.mockResolvedValue({ ok: true, connectedAccountId: "ig1", boostedFacebookCrosspost });
    expect((await PATCH(post({ connectedAccountId: "ig1", boostedFacebookCrosspost }), params("c1"))).status).toBe(200);
    expect(saveCrosspostMock).toHaveBeenCalledWith({ campaignId: "c1", connectedAccountId: "ig1", boostedFacebookCrosspost });
    expect(requireAdminMock).toHaveBeenCalledWith("boosted-accounts.attach");
  });
  it.each([null, "true", undefined])("refuses non-boolean intent %s", async boostedFacebookCrosspost => {
    expect((await PATCH(post({ connectedAccountId: "ig1", boostedFacebookCrosspost }), params("c1"))).status).toBe(400);
    expect(saveCrosspostMock).not.toHaveBeenCalled();
  });
});

describe("PATCH Facebook analytics source", () => {
  it.each([
    { facebookScrapeUrl: "https://facebook.com/acme", facebookResourceKind: "PAGE" },
    { facebookScrapeUrl: null, facebookResourceKind: "PROFILE" },
  ])("saves or clears independently from cross-posting: %j", async source => {
    saveScrapeSourceMock.mockResolvedValue({ ok: true, connectedAccountId: "ig1", ...source });
    expect((await PATCH(post({ connectedAccountId: "ig1", ...source }), params("c1"))).status).toBe(200);
    expect(saveScrapeSourceMock).toHaveBeenCalledWith({ campaignId: "c1", connectedAccountId: "ig1", ...source });
    expect(saveCrosspostMock).not.toHaveBeenCalled();
  });

  it.each([
    { facebookScrapeUrl: "https://facebook.com/acme", facebookResourceKind: "GROUP" },
    { facebookScrapeUrl: "https://facebook.com/acme" },
    { facebookScrapeUrl: "https://facebook.com/acme", facebookResourceKind: "PAGE", boostedFacebookCrosspost: true },
  ])("rejects invalid or blended intent: %j", async body => {
    expect((await PATCH(post({ connectedAccountId: "ig1", ...body }), params("c1"))).status).toBe(400);
    expect(saveScrapeSourceMock).not.toHaveBeenCalled();
    expect(saveCrosspostMock).not.toHaveBeenCalled();
  });
});

describe("PATCH verified analytics identity", () => {
  it("passes the exact target, source, platform and real admin to the verifier", async () => {
    prismaMock.accountFindFirst.mockResolvedValue({ id: "partner" });
    analyticsMock.verify.mockResolvedValue({ id: "link" });
    expect((await PATCH(post({ analyticsTargetAccountId: "partner", analyticsSourceAccountId: "pfm", metricPlatform: "YOUTUBE" }), params("c1"))).status).toBe(200);
    expect(analyticsMock.verify).toHaveBeenCalledWith({ targetAccountId: "partner", sourceAccountId: "pfm", metricPlatform: "YOUTUBE", adminUserId: "admin_1" });
  });
  it("refuses a target outside the route campaign before verification", async () => {
    prismaMock.accountFindFirst.mockResolvedValue(null);
    expect((await PATCH(post({ analyticsTargetAccountId: "other", analyticsSourceAccountId: "pfm", metricPlatform: "INSTAGRAM" }), params("c1"))).status).toBe(409);
    expect(analyticsMock.verify).not.toHaveBeenCalled();
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  saveScrapeSourceMock.mockResolvedValue({ ok: true });
  probeMock.mockResolvedValue({ status: "unknown", message: "Public posts could not be verified." });
  requireAdminMock.mockResolvedValue({ userId: "admin_1", error: null });
  driver.resolveMode.mockResolvedValue({
    mode: "ADMIN_CONTROLLED",
    determined: true,
    unavailable: false,
    campaign: { id: "c1", userId: "creator_1" },
  });
  driver.list.mockResolvedValue({ rows: [], unavailable: false });
  driver.connect.mockResolvedValue({
    ok: true,
    account: { id: "a1", platform: "INSTAGRAM", username: "x", campaignId: "c1" },
    attributionId: "aac_1",
  });
  driver.detach.mockResolvedValue({ ok: true });
  driver.attachPartner.mockResolvedValue({
    ok: true,
    account: { id: "a2", platform: "INSTAGRAM", username: "jamie", campaignId: "c1" },
    attributionId: "aac_p",
  });
  prismaMock.campaignFindUnique.mockResolvedValue({
    id: "c1",
    name: "Summer push",
    userId: "creator_1",
    boostedFacebookCrosspost: true,
  });
  prismaMock.accountFindMany.mockResolvedValue([]);
  prismaMock.accountFindFirst.mockResolvedValue(null);
  prismaMock.queryRaw.mockResolvedValue([]);
  analyticsMock.list.mockResolvedValue([]);
});

it("returns an advisory without undoing a saved partner attachment", async () => {
  const response = await POST(post({ platform: "INSTAGRAM", handle: "jamie" }), params("c1"));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, readability: { status: "unknown" } });
  expect(probeMock).toHaveBeenCalledWith("INSTAGRAM", "jamie", undefined);
});

it("attaches a SNAPCHAT partner handle without probing a feed that does not exist", async () => {
  const response = await POST(post({ platform: "SNAPCHAT", handle: "kenthustles" }), params("c1"));
  expect(response.status).toBe(200);
  expect(driver.attachPartner).toHaveBeenCalledWith(expect.objectContaining({ platform: "SNAPCHAT", handle: "kenthustles" }));
  expect(await response.json()).toMatchObject({ ok: true, readability: { status: "unknown", message: "Saved. Snapchat views are not tracked yet." } });
  expect(probeMock).not.toHaveBeenCalled();
});

it("surfaces Swello trial reel eligibility read-only next to the Facebook link", async () => {
  prismaMock.accountFindMany.mockResolvedValue([
    { id: "ig", platform: "INSTAGRAM", username: "kentinvests", provider: "PARTNER", campaignId: "c1", disconnectedAt: null, swelloAccountMapping: { facebookLinked: true, trialReelEligible: true } },
    { id: "ig2", platform: "INSTAGRAM", username: "krishdoesai", provider: "PARTNER", campaignId: "c1", disconnectedAt: null, swelloAccountMapping: { facebookLinked: true, trialReelEligible: false } },
    { id: "sc", platform: "SNAPCHAT", username: "kenthustles", provider: "PARTNER", campaignId: "c1", disconnectedAt: null, swelloAccountMapping: { facebookLinked: null, trialReelEligible: null } },
  ]);
  const body = await (await GET(undefined as never, params("c1"))).json();
  expect(body.creatorAccounts.map((a: { id: string; swelloTrialReelEligible: unknown }) => [a.id, a.swelloTrialReelEligible])).toEqual([["ig", true], ["ig2", false], ["sc", null]]);
  expect(prismaMock.accountFindMany.mock.calls[0][0].select.swelloAccountMapping).toEqual({ select: { facebookLinked: true, trialReelEligible: true } });
});

it("never probes refused attachments or ordinary OAuth bindings", async () => {
  driver.attachPartner.mockResolvedValueOnce({ ok: false, reason: "NOT_BOOSTED" });
  expect((await POST(post({ platform: "INSTAGRAM", handle: "jamie" }), params("c1"))).status).toBe(409);
  expect((await POST(post({ accountId: "a1" }), params("c1"))).status).toBe(200);
  expect(probeMock).not.toHaveBeenCalled();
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
    // 2026-08-14 staleness fix: a Serializable write-conflict caught inside
    // the driver's transaction — the campaign/account/slot moved underneath
    // the request. 409, not 500: well-formed request, wrong-state world.
    ["CONFLICT", 409],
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

  it("⛔ an extra key on the existing-account body is a 400 (strict)", async () => {
    const res = await POST(post({ accountId: "a1", password: "hunter2" }), params("c1"));
    expect(res.status).toBe(400);
    expect(driver.connect).not.toHaveBeenCalled();
  });
});

describe("POST partner handle", () => {
  const handleBody = {
    platform: "INSTAGRAM",
    handle: "jamie",
    note: "onboarding call",
  };

  // ⚠️ ONE handle field only (owner, 2026-08-29: *"I shouldnt have to enter
  // the handle 2x"*). `handleConfirm` is gone from the schema, so a body that
  // still sends it is a 400 under `.strict()` — pinned below.
  it("forwards the REAL admin id and the single handle to the partner driver", async () => {
    requireAdminMock.mockResolvedValue({ userId: "real_admin", error: null });
    const res = await POST(post(handleBody), params("c1"));
    expect(res.status).toBe(200);
    expect(driver.attachPartner).toHaveBeenCalledWith({
      adminUserId: "real_admin",
      campaignId: "c1",
      platform: "INSTAGRAM",
      handle: "jamie",
      note: "onboarding call",
    });
    expect(driver.connect).not.toHaveBeenCalled();
  });

  it("⛔ a leftover handleConfirm key is a 400 (strict) — the confirm field is gone", async () => {
    const res = await POST(
      post({ ...handleBody, handleConfirm: "jamie" }),
      params("c1"),
    );
    expect(res.status).toBe(400);
    expect(driver.attachPartner).not.toHaveBeenCalled();
  });

  it("⛔ a password extra key is a 400 and never reaches either driver", async () => {
    const res = await POST(
      post({ ...handleBody, password: "hunter2" }),
      params("c1"),
    );
    expect(res.status).toBe(400);
    expect(driver.attachPartner).not.toHaveBeenCalled();
    expect(driver.connect).not.toHaveBeenCalled();
  });

  it("⛔ accountId + handle together is a 400", async () => {
    const res = await POST(post({ ...handleBody, accountId: "a1" }), params("c1"));
    expect(res.status).toBe(400);
    expect(driver.attachPartner).not.toHaveBeenCalled();
    expect(driver.connect).not.toHaveBeenCalled();
  });

  it.each([
    ["INVALID_HANDLE", 400],
    ["INVALID_PLATFORM", 400],
    ["NOT_BOOSTED", 409],
    ["PLATFORM_SLOT_TAKEN", 409],
    ["HANDLE_ON_ANOTHER_CAMPAIGN", 409],
  ])("%s → %i", async (reason, status) => {
    driver.attachPartner.mockResolvedValue({ ok: false, reason, message: "nope" });
    const res = await POST(post(handleBody), params("c1"));
    expect(res.status).toBe(status);
    expect((await res.json()).reason).toBe(reason);
  });
});

describe("GET surfaces a STALE admin connection instead of hiding it", () => {
  it("reports an unreadable audit table as unknown rather than no connections", async () => {
    driver.list.mockResolvedValue({ rows: [], unavailable: true });
    const body = await (await GET(undefined as never, params("c1"))).json();
    expect(body.connections).toEqual([]);
    expect(body.connectionsUnavailable).toBe(true);
  });

  it("reports a failed partner-account read as unknown rather than no links", async () => {
    prismaMock.accountFindMany.mockRejectedValue(new Error("connection dropped"));
    const body = await (await GET(undefined as never, params("c1"))).json();
    expect(body.creatorAccounts).toEqual([]);
    expect(body.creatorAccountsUnavailable).toBe(true);
  });

  it("campaign still boosted + live rows → not stale", async () => {
    driver.list.mockResolvedValue({ rows: [
      { id: "x", connectedAccountId: "a1", detachedAt: null },
    ], unavailable: false });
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
    driver.list.mockResolvedValue({ rows: [
      { id: "x", connectedAccountId: "a1", detachedAt: null },
    ], unavailable: false });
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
    driver.list.mockResolvedValue({ rows: [
      { id: "x", connectedAccountId: "a1", detachedAt: new Date() },
    ], unavailable: false });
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

describe("GET also surfaces campaign identity + the owner's accounts, for the attach picker", () => {
  it("reports the deal's crosspost intent separately from observed Facebook capability", async () => {
    prismaMock.accountFindMany.mockResolvedValue([{ id: "ig", platform: "INSTAGRAM", username: "same.name", provider: "PARTNER", campaignId: "c1", disconnectedAt: null, boostedFacebookScrapeUrl: "https://www.facebook.com/acme", boostedFacebookSyncState: { v: 0, resourceKind: "PROFILE" }, swelloAccountMapping: { facebookLinked: false } }]);
    const body = await (await GET(undefined as never, params("c1"))).json();
    expect(body.creatorAccounts[0]).toMatchObject({ boostedFacebookCrosspost: true, swelloFacebookLinked: false, facebookScrapeUrl: "https://www.facebook.com/acme", facebookResourceKind: "PROFILE" });
    // The deal row is the source: the retired account column is not selected.
    expect(prismaMock.campaignFindUnique.mock.calls[0][0].select).toMatchObject({ boostedFacebookCrosspost: true });
    expect(prismaMock.accountFindMany.mock.calls[0][0].select).not.toHaveProperty("boostedFacebookCrosspost");
  });
  it.each([true, false])("gives only this deal's partner Instagram row the deal value (%s); rows on other deals get null", async deal => {
    prismaMock.campaignFindUnique.mockResolvedValue({ id: "c1", name: "Summer push", userId: "creator_1", boostedFacebookCrosspost: deal });
    prismaMock.accountFindMany.mockResolvedValue([
      { id: "ig-here", platform: "INSTAGRAM", username: "a", provider: "PARTNER", campaignId: "c1", disconnectedAt: null, swelloAccountMapping: null },
      { id: "ig-other-deal", platform: "INSTAGRAM", username: "b", provider: "PARTNER", campaignId: "c2", disconnectedAt: null, swelloAccountMapping: null },
      { id: "ig-unattached", platform: "INSTAGRAM", username: "c", provider: "PARTNER", campaignId: null, disconnectedAt: null, swelloAccountMapping: null },
      { id: "tt-here", platform: "TIKTOK", username: "d", provider: "PARTNER", campaignId: "c1", disconnectedAt: null, swelloAccountMapping: null },
      { id: "ig-direct-here", platform: "INSTAGRAM", username: "e", provider: "META_DIRECT", campaignId: "c1", disconnectedAt: null, swelloAccountMapping: null },
    ]);
    const body = await (await GET(undefined as never, params("c1"))).json();
    expect(body.creatorAccounts.map((a: { id: string; boostedFacebookCrosspost: unknown }) => [a.id, a.boostedFacebookCrosspost])).toEqual([
      ["ig-here", deal], ["ig-other-deal", null], ["ig-unattached", null], ["tt-here", null], ["ig-direct-here", null],
    ]);
  });
  it("returns campaignName and creatorAccounts from a PLAIN query — independent of the driver mock", async () => {
    prismaMock.accountFindMany.mockResolvedValue([
      { id: "a1", platform: "INSTAGRAM", username: "x", provider: "META_DIRECT", disconnectedAt: null, campaignId: "c1" },
      { id: "a2", platform: "TIKTOK", username: "y", provider: "PARTNER", disconnectedAt: null, campaignId: null },
    ]);
    const body = await (await GET(undefined as never, params("c1"))).json();
    expect(body.campaignName).toBe("Summer push");
    expect(body.creatorAccounts).toEqual([
      { id: "a1", platform: "INSTAGRAM", username: "x", provider: "META_DIRECT", disconnectedAt: null, campaignId: "c1", boostedFacebookCrosspost: null, swelloFacebookLinked: null, swelloTrialReelEligible: null, facebookScrapeUrl: null, facebookResourceKind: "PAGE" },
      { id: "a2", platform: "TIKTOK", username: "y", provider: "PARTNER", disconnectedAt: null, campaignId: null, boostedFacebookCrosspost: null, swelloFacebookLinked: null, swelloTrialReelEligible: null },
    ]);
    // Scoped to the CAMPAIGN OWNER, not the acting admin.
    expect(prismaMock.accountFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "creator_1", disconnectedAt: null },
        select: expect.objectContaining({ provider: true }),
      }),
    );
  });

  it("⛔ THE UNDEPLOYED-MIGRATION CASE: `fulfilment` missing (determined:false) still shows the picker's data", async () => {
    // This is the case the task brief calls out by name — the screen's FIRST
    // real-world state. `resolveCampaignConnectMode` has already fallen back
    // (mocked above via driver.resolveMode), but the campaign/accounts query
    // is a SEPARATE, narrower query that never touches `fulfilment` — so an
    // admin can still see who owns the campaign and what could be attached,
    // even though attaching itself is correctly refused elsewhere (NOT_BOOSTED).
    driver.resolveMode.mockResolvedValue({
      mode: "CREATOR_CONNECTED",
      determined: false,
      unavailable: true,
      campaign: null,
    });
    prismaMock.accountFindMany.mockResolvedValue([
      { id: "a1", platform: "INSTAGRAM", username: "x", disconnectedAt: null, campaignId: null },
    ]);
    const body = await (await GET(undefined as never, params("c1"))).json();
    expect(body.unavailable).toBe(true);
    expect(body.campaignName).toBe("Summer push");
    expect(body.creatorAccounts).toHaveLength(1);
  });

  it("a campaign that does not exist at all → campaignName null, creatorAccounts empty, no throw", async () => {
    prismaMock.campaignFindUnique.mockResolvedValue(null);
    const body = await (await GET(undefined as never, params("missing"))).json();
    expect(body.campaignName).toBeNull();
    expect(body.creatorAccounts).toEqual([]);
  });

  it("surfaces a missing Facebook metadata migration instead of reporting a blank saved URL", async () => {
    prismaMock.accountFindMany.mockRejectedValue(Object.assign(new Error("missing column"), { code: "P2022" }));
    const response = await GET(undefined as never, params("c1"));
    expect(response.status).toBe(500);
  });
});

describe("DELETE — detach", () => {
  it("⛔ a NON-admin is rejected before the driver is touched", async () => {
    requireAdminMock.mockResolvedValue({
      userId: null,
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await DELETE(del({ accountId: "a1" }), params("c1"));
    expect(res.status).toBe(403);
    expect(driver.detach).not.toHaveBeenCalled();
  });

  it("forwards the REAL admin id, campaign and account to the driver", async () => {
    requireAdminMock.mockResolvedValue({ userId: "real_admin", error: null });
    await DELETE(del({ accountId: "a1" }), params("c1"));
    expect(driver.detach).toHaveBeenCalledWith({
      adminUserId: "real_admin",
      campaignId: "c1",
      connectedAccountId: "a1",
    });
  });

  it("a successful detach returns 200 with the driver's result", async () => {
    const res = await DELETE(del({ accountId: "a1" }), params("c1"));
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  it.each([
    ["NOT_FOUND", 404],
    ["UNAVAILABLE", 409],
  ])("%s → %i", async (reason, status) => {
    driver.detach.mockResolvedValue({ ok: false, reason, message: "nope" });
    const res = await DELETE(del({ accountId: "a1" }), params("c1"));
    expect(res.status).toBe(status);
    expect((await res.json()).reason).toBe(reason);
  });

  it("a malformed body is a 400 and never reaches the driver", async () => {
    const res = await DELETE(del({ accountId: "" }), params("c1"));
    expect(res.status).toBe(400);
    expect(driver.detach).not.toHaveBeenCalled();
  });
});
