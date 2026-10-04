import { beforeEach, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
  campaigns: vi.fn(), creatorMappings: vi.fn(), accountMappings: vi.fn(), adminConnections: vi.fn(),
  verify: vi.fn(), reconcile: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {
  campaign: { findMany: f.campaigns },
  swelloCreatorMapping: { findMany: f.creatorMappings },
  swelloAccountMapping: { findMany: f.accountMappings },
  adminAccountConnection: { findFirst: f.adminConnections },
} }));
vi.mock("../account-mapping", async () => {
  const actual = await vi.importActual<typeof import("../account-mapping")>("../account-mapping");
  return { ...actual, verifySwelloCreatorMapping: f.verify };
});
vi.mock("../legacy-account-adoption", async () => {
  const actual = await vi.importActual<typeof import("../legacy-account-adoption")>("../legacy-account-adoption");
  return { ...actual, reconcileSwelloLegacyAccounts: f.reconcile };
});

import { normaliseHandle, planSwelloAutoLinks, runSwelloAutoLink, type AutoLinkDeal } from "../auto-link";
import { SwelloMappingRefusal } from "../account-mapping";

const acct = (id: number, platform: string, username: string, schedulable = true) => ({ id, platform, username, schedulable, unschedulable_reason: null, facebook_linked: false });
const snapshot = (creators: { id: number; accounts: ReturnType<typeof acct>[] }[]) => ({ data: { creators, unassigned_accounts: [] } }) as never;
const legacy = (id: string, platform: string, username: string) => ({ id, platform, username, platformUserId: `partner:${username.toLowerCase()}`, providerAccountId: null });
const deal = (campaignId: string, accounts: AutoLinkDeal["accounts"], mappedRemoteCreatorId: number | null = null): AutoLinkDeal => ({ campaignId, creatorUserId: `u-${campaignId}`, mappedRemoteCreatorId, accounts });
const FOLK_REMOTE = { id: 33, accounts: [acct(717, "tiktok", "lockedinwithragz"), acct(718, "instagram", "lockinwithragz"), acct(719, "youtube", "lockedinwithragz")] };
const FOLK = deal("folk", [legacy("tt", "TIKTOK", "lockedinwithragz"), legacy("ig", "INSTAGRAM", "@LockInWithRagz "), legacy("yt", "YOUTUBE", "lockedinwithragz")]);

it("normalises handles: lowercase, no leading @, no whitespace", () => {
  expect(normaliseHandle("  @LockIn_Ragz ")).toBe("lockin_ragz");
});

it("a unique exact match links the creator and pairs every account", () => {
  expect(planSwelloAutoLinks([FOLK], snapshot([FOLK_REMOTE, { id: 26, accounts: [acct(1, "tiktok", "someoneelse")] }]), new Map(), new Set())).toEqual([
    { campaignId: "folk", creatorUserId: "u-folk", remoteCreatorId: 33, needsMapping: true, accounts: [
      { connectedAccountId: "tt", remoteAccountId: 717, platform: "TIKTOK" },
      { connectedAccountId: "ig", remoteAccountId: 718, platform: "INSTAGRAM" },
      { connectedAccountId: "yt", remoteAccountId: 719, platform: "YOUTUBE" },
    ] },
  ]);
});

it("several matching creators link nothing", () => {
  const twin = { id: 40, accounts: [acct(900, "tiktok", "lockedinwithragz")] };
  expect(planSwelloAutoLinks([FOLK], snapshot([FOLK_REMOTE, twin]), new Map(), new Set())).toEqual([{ campaignId: "folk", refusal: "several_creators_match" }]);
});

it("a creator already linked to another deal links nothing", () => {
  expect(planSwelloAutoLinks([FOLK], snapshot([FOLK_REMOTE]), new Map([[33, "other-deal"]]), new Set())).toEqual([{ campaignId: "folk", refusal: "creator_linked_elsewhere" }]);
});

it("one creator matching two unlinked deals links neither", () => {
  const copy = deal("copy", [legacy("tt2", "TIKTOK", "lockedinwithragz")]);
  expect(planSwelloAutoLinks([FOLK, copy], snapshot([FOLK_REMOTE]), new Map(), new Set())).toEqual([
    { campaignId: "folk", refusal: "creator_matches_several_deals" }, { campaignId: "copy", refusal: "creator_matches_several_deals" },
  ]);
});

it("no match, and a handle only on another platform, are named apart", () => {
  expect(planSwelloAutoLinks([deal("a", [legacy("x", "TIKTOK", "nobody")])], snapshot([FOLK_REMOTE]), new Map(), new Set())).toEqual([{ campaignId: "a", refusal: "no_match" }]);
  expect(planSwelloAutoLinks([deal("b", [legacy("x", "INSTAGRAM", "lockedinwithragz")])], snapshot([FOLK_REMOTE]), new Map(), new Set())).toEqual([{ campaignId: "b", refusal: "platform_mismatch" }]);
});

it("a partial match links only the matched accounts; the rest stay as they are", () => {
  const partial = deal("p", [legacy("tt", "TIKTOK", "lockedinwithragz"), legacy("ig", "INSTAGRAM", "different")]);
  expect(planSwelloAutoLinks([partial], snapshot([FOLK_REMOTE]), new Map(), new Set())).toEqual([
    { campaignId: "p", creatorUserId: "u-p", remoteCreatorId: 33, needsMapping: true, accounts: [{ connectedAccountId: "tt", remoteAccountId: 717, platform: "TIKTOK" }] },
  ]);
});

it("an already-linked deal (crash resume, or a manual link) adopts within its own creator only", () => {
  const resumed = deal("folk", FOLK.accounts, 33);
  const twin = { id: 40, accounts: [acct(900, "tiktok", "lockedinwithragz")] };
  expect(planSwelloAutoLinks([resumed], snapshot([FOLK_REMOTE, twin]), new Map([[33, "folk"]]), new Set([717]))).toEqual([
    { campaignId: "folk", creatorUserId: "u-folk", remoteCreatorId: 33, needsMapping: false, accounts: [
      { connectedAccountId: "ig", remoteAccountId: 718, platform: "INSTAGRAM" }, { connectedAccountId: "yt", remoteAccountId: 719, platform: "YOUTUBE" },
    ] },
  ]);
});

it("matched accounts the partner has not activated are refused, not adopted", () => {
  const waiting = { id: 33, accounts: [acct(717, "tiktok", "lockedinwithragz", false)] };
  expect(planSwelloAutoLinks([deal("w", [legacy("tt", "TIKTOK", "lockedinwithragz")])], snapshot([waiting]), new Map(), new Set())).toEqual([{ campaignId: "w", refusal: "partner_not_ready" }]);
});

// ── the worker step ────────────────────────────────────────────────────────
const FOLK_ROW = { id: "folk", userId: "u-folk", swelloCreatorMapping: null, connectedAccounts: FOLK.accounts };
beforeEach(() => {
  vi.clearAllMocks();
  f.campaigns.mockResolvedValue([FOLK_ROW]);
  f.creatorMappings.mockResolvedValue([]);
  f.accountMappings.mockResolvedValue([]);
  f.adminConnections.mockResolvedValue({ connectedByAdminId: "benson-admin" });
  f.verify.mockResolvedValue({ id: "m1" });
  f.reconcile.mockResolvedValue({ accounts: [] });
});

it("links then adopts through the SAME adoption path the admin form uses", async () => {
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const result = await runSwelloAutoLink(snapshot([FOLK_REMOTE]));
  expect(f.verify).toHaveBeenCalledWith({ remoteCreatorId: 33, creatorUserId: "u-folk", campaignId: "folk", adminUserId: "benson-admin" }, expect.anything());
  expect(f.reconcile).toHaveBeenCalledWith({ campaignId: "folk", creatorUserId: "u-folk", remoteCreatorId: 33, accounts: expect.arrayContaining([{ connectedAccountId: "tt", remoteAccountId: 717, platform: "TIKTOK" }]) }, expect.any(Function), { apply: true });
  expect(f.verify.mock.invocationCallOrder[0]).toBeLessThan(f.reconcile.mock.invocationCallOrder[0]);
  expect(result.linked).toEqual([{ campaignId: "folk", remoteCreatorId: 33, connectedAccountIds: ["tt", "ig", "yt"] }]);
  expect(info.mock.calls.some(c => String(c[0]).includes("swello.auto_link") && JSON.stringify(c).includes("folk") && JSON.stringify(c).includes("33"))).toBe(true);
  info.mockRestore();
});

it("dry run writes nothing", async () => {
  const result = await runSwelloAutoLink(snapshot([FOLK_REMOTE]), { dryRun: true });
  expect(f.verify).not.toHaveBeenCalled(); expect(f.reconcile).not.toHaveBeenCalled();
  expect(result.plans).toHaveLength(1);
});

it("resumes after a crash between link and adopt: the next tick adopts without re-linking", async () => {
  f.campaigns.mockResolvedValue([{ ...FOLK_ROW, swelloCreatorMapping: { remoteCreatorId: 33, revokedAt: null } }]);
  f.creatorMappings.mockResolvedValue([{ remoteCreatorId: 33, campaignId: "folk" }]);
  await runSwelloAutoLink(snapshot([FOLK_REMOTE]));
  expect(f.verify).not.toHaveBeenCalled();
  expect(f.reconcile).toHaveBeenCalledOnce();
});

it("concurrent tick: a lost link race or a conflict defers to the next tick and never throws", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  f.verify.mockRejectedValueOnce(new SwelloMappingRefusal("MAPPING_CONFLICT"));
  const result = await runSwelloAutoLink(snapshot([FOLK_REMOTE]));
  expect(f.reconcile).not.toHaveBeenCalled();
  expect(result.refused).toEqual([{ campaignId: "folk", refusal: "link_conflict" }]);
  f.verify.mockRejectedValueOnce(Object.assign(new Error("serialize"), { code: "P2034" }));
  expect((await runSwelloAutoLink(snapshot([FOLK_REMOTE]))).refused).toEqual([{ campaignId: "folk", refusal: "retry_next_tick" }]);
});

it("a revoked link is never re-linked automatically", async () => {
  f.campaigns.mockResolvedValue([{ ...FOLK_ROW, swelloCreatorMapping: { remoteCreatorId: 33, revokedAt: new Date() } }]);
  const result = await runSwelloAutoLink(snapshot([FOLK_REMOTE]));
  expect(f.verify).not.toHaveBeenCalled();
  expect(result.refused).toEqual([{ campaignId: "folk", refusal: "creator_link_revoked" }]);
});

it("no admin attach record means no automatic verifier, so nothing links", async () => {
  f.adminConnections.mockResolvedValue(null);
  const result = await runSwelloAutoLink(snapshot([FOLK_REMOTE]));
  expect(f.verify).not.toHaveBeenCalled();
  expect(result.refused).toEqual([{ campaignId: "folk", refusal: "no_admin_attach_record" }]);
});
