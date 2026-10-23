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
import { legacyAdoptionPlanSchema } from "../legacy-account-adoption";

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
  expect(planSwelloAutoLinks([FOLK], snapshot([FOLK_REMOTE, { id: 26, accounts: [acct(1, "tiktok", "someoneelse")] }]), new Set())).toEqual([
    { campaignId: "folk", creatorUserId: "u-folk", remoteCreatorId: 33, needsMapping: true, accounts: [
      { connectedAccountId: "tt", remoteAccountId: 717, platform: "TIKTOK" },
      { connectedAccountId: "ig", remoteAccountId: 718, platform: "INSTAGRAM" },
      { connectedAccountId: "yt", remoteAccountId: 719, platform: "YOUTUBE" },
    ] },
  ]);
});

it("several matching creators link nothing", () => {
  const twin = { id: 40, accounts: [acct(900, "tiktok", "lockedinwithragz")] };
  expect(planSwelloAutoLinks([FOLK], snapshot([FOLK_REMOTE, twin]), new Set())).toEqual([{ campaignId: "folk", refusal: "several_creators_match" }]);
});

it("a creator already linked to another deal still plans (one creator may back several deals)", () => {
  // The other deal's link is invisible to the planner; only adopted accounts exclude.
  expect(planSwelloAutoLinks([FOLK], snapshot([FOLK_REMOTE]), new Set([719]))).toEqual([
    { campaignId: "folk", creatorUserId: "u-folk", remoteCreatorId: 33, needsMapping: true, accounts: [
      { connectedAccountId: "tt", remoteAccountId: 717, platform: "TIKTOK" }, { connectedAccountId: "ig", remoteAccountId: 718, platform: "INSTAGRAM" },
    ] },
  ]);
});

it("two deals wanting the same remote account: neither gets it; a deal left with nothing is refused", () => {
  const copy = deal("copy", [legacy("tt2", "TIKTOK", "lockedinwithragz")]);
  expect(planSwelloAutoLinks([FOLK, copy], snapshot([FOLK_REMOTE]), new Set())).toEqual([
    { campaignId: "folk", creatorUserId: "u-folk", remoteCreatorId: 33, needsMapping: true, accounts: [
      { connectedAccountId: "ig", remoteAccountId: 718, platform: "INSTAGRAM" }, { connectedAccountId: "yt", remoteAccountId: 719, platform: "YOUTUBE" },
    ] },
    { campaignId: "copy", refusal: "account_matches_several_deals" },
  ]);
});

// Production 2026-10-05: Swello creator 42 "Kent" backs two customers' deals.
const KENT_REMOTE = { id: 42, accounts: [
  acct(4201, "tiktok", "kenthustles"), acct(4202, "instagram", "kenthustles"), acct(4203, "youtube", "kent-hustlesb2b"),
  acct(4204, "tiktok", "kentinvests"), acct(4205, "instagram", "kentinvests"), acct(4206, "youtube", "investingwithkent007"),
] };
const HIGGSFIELD = deal("higgsfield", [legacy("h-yt", "YOUTUBE", "kenthustles"), legacy("h-tt", "TIKTOK", "kenthustles"), legacy("h-ig", "INSTAGRAM", "kenthustles")]);
const INVO = deal("invo", [legacy("i-yt", "YOUTUBE", "investingwithkent007"), legacy("i-tt", "TIKTOK", "kentinvests"), legacy("i-ig", "INSTAGRAM", "kentinvests")]);

it("production shape: Kent (42) backs Higgsfield and Invo, each gets only its own accounts", () => {
  const results = planSwelloAutoLinks([HIGGSFIELD, INVO], snapshot([KENT_REMOTE]), new Set());
  expect(results).toEqual([
    // Higgsfield's youtube "kenthustles" does not match "kent-hustlesb2b": stays unplanned.
    { campaignId: "higgsfield", creatorUserId: "u-higgsfield", remoteCreatorId: 42, needsMapping: true, accounts: [
      { connectedAccountId: "h-tt", remoteAccountId: 4201, platform: "TIKTOK" }, { connectedAccountId: "h-ig", remoteAccountId: 4202, platform: "INSTAGRAM" },
    ] },
    { campaignId: "invo", creatorUserId: "u-invo", remoteCreatorId: 42, needsMapping: true, accounts: [
      { connectedAccountId: "i-yt", remoteAccountId: 4206, platform: "YOUTUBE" }, { connectedAccountId: "i-tt", remoteAccountId: 4204, platform: "TIKTOK" },
      { connectedAccountId: "i-ig", remoteAccountId: 4205, platform: "INSTAGRAM" },
    ] },
  ]);
});

// Live 2026-10-19: Kent's Snapchat is Swello account 747 "kenthustles" on creator 42.
const KENT_WITH_SNAP = { ...KENT_REMOTE, accounts: [...KENT_REMOTE.accounts, acct(747, "snapchat", "kenthustles")] };

it("a SNAPCHAT handle on exactly one of Kent's deals is adopted there", () => {
  const higgsfield = deal("higgsfield", [...HIGGSFIELD.accounts, legacy("h-sc", "SNAPCHAT", "@kenthustles")]);
  const [h, i] = planSwelloAutoLinks([higgsfield, INVO], snapshot([KENT_WITH_SNAP]), new Set());
  expect(h).toMatchObject({ campaignId: "higgsfield", remoteCreatorId: 42 });
  expect("accounts" in h && h.accounts).toContainEqual({ connectedAccountId: "h-sc", remoteAccountId: 747, platform: "SNAPCHAT" });
  expect("accounts" in i && i.accounts.some(a => a.platform === "SNAPCHAT")).toBe(false);
});

it("the same SNAPCHAT handle on both of Kent's deals goes to neither", () => {
  const higgsfield = deal("higgsfield", [legacy("h-sc", "SNAPCHAT", "kenthustles")]);
  const invo = deal("invo", [legacy("i-sc", "SNAPCHAT", "kenthustles")]);
  expect(planSwelloAutoLinks([higgsfield, invo], snapshot([KENT_WITH_SNAP]), new Set())).toEqual([
    { campaignId: "higgsfield", refusal: "account_matches_several_deals" },
    { campaignId: "invo", refusal: "account_matches_several_deals" },
  ]);
});

it("a deal with IG+TT+YT+SNAPCHAT handles plans all four, and the adoption schema accepts the plan", () => {
  const remote = { id: 50, accounts: [acct(1, "instagram", "four"), acct(2, "tiktok", "four"), acct(3, "youtube", "four"), acct(4, "snapchat", "four")] };
  const four = deal("four", [legacy("ig", "INSTAGRAM", "four"), legacy("tt", "TIKTOK", "four"), legacy("yt", "YOUTUBE", "four"), legacy("sc", "SNAPCHAT", "four")]);
  const [plan] = planSwelloAutoLinks([four], snapshot([remote]), new Set());
  expect("accounts" in plan && plan.accounts.map(a => a.platform)).toEqual(["INSTAGRAM", "TIKTOK", "YOUTUBE", "SNAPCHAT"]);
  // The ZodError wedge: a plan the schema refuses is not a LegacyAdoptionRefusal,
  // so auto-link would log retry_next_tick for this deal on every tick forever.
  if (!("accounts" in plan)) throw new Error("expected a plan");
  expect(() => legacyAdoptionPlanSchema.parse({ campaignId: plan.campaignId, creatorUserId: plan.creatorUserId, remoteCreatorId: plan.remoteCreatorId, accounts: plan.accounts })).not.toThrow();
});

it("no match, and a handle only on another platform, are named apart", () => {
  expect(planSwelloAutoLinks([deal("a", [legacy("x", "TIKTOK", "nobody")])], snapshot([FOLK_REMOTE]), new Set())).toEqual([{ campaignId: "a", refusal: "no_match" }]);
  expect(planSwelloAutoLinks([deal("b", [legacy("x", "INSTAGRAM", "lockedinwithragz")])], snapshot([FOLK_REMOTE]), new Set())).toEqual([{ campaignId: "b", refusal: "platform_mismatch" }]);
});

it("a partial match links only the matched accounts; the rest stay as they are", () => {
  const partial = deal("p", [legacy("tt", "TIKTOK", "lockedinwithragz"), legacy("ig", "INSTAGRAM", "different")]);
  expect(planSwelloAutoLinks([partial], snapshot([FOLK_REMOTE]), new Set())).toEqual([
    { campaignId: "p", creatorUserId: "u-p", remoteCreatorId: 33, needsMapping: true, accounts: [{ connectedAccountId: "tt", remoteAccountId: 717, platform: "TIKTOK" }] },
  ]);
});

it("an already-linked deal (crash resume, or a manual link) adopts within its own creator only", () => {
  const resumed = deal("folk", FOLK.accounts, 33);
  const twin = { id: 40, accounts: [acct(900, "tiktok", "lockedinwithragz")] };
  expect(planSwelloAutoLinks([resumed], snapshot([FOLK_REMOTE, twin]), new Set([717]))).toEqual([
    { campaignId: "folk", creatorUserId: "u-folk", remoteCreatorId: 33, needsMapping: false, accounts: [
      { connectedAccountId: "ig", remoteAccountId: 718, platform: "INSTAGRAM" }, { connectedAccountId: "yt", remoteAccountId: 719, platform: "YOUTUBE" },
    ] },
  ]);
});

it("matched accounts the partner has not activated are refused, not adopted", () => {
  const waiting = { id: 33, accounts: [acct(717, "tiktok", "lockedinwithragz", false)] };
  expect(planSwelloAutoLinks([deal("w", [legacy("tt", "TIKTOK", "lockedinwithragz")])], snapshot([waiting]), new Set())).toEqual([{ campaignId: "w", refusal: "partner_not_ready" }]);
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

it("two deals sharing one creator both link and adopt in the same tick", async () => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  f.campaigns.mockResolvedValue([HIGGSFIELD, INVO].map(d => ({ id: d.campaignId, userId: d.creatorUserId, swelloCreatorMapping: null, connectedAccounts: d.accounts })));
  const result = await runSwelloAutoLink(snapshot([KENT_REMOTE]));
  expect(f.verify).toHaveBeenCalledTimes(2);
  expect(f.verify.mock.calls.map(c => [c[0].campaignId, c[0].remoteCreatorId])).toEqual([["higgsfield", 42], ["invo", 42]]);
  expect(result.refused).toEqual([]);
  expect(result.linked).toEqual([
    { campaignId: "higgsfield", remoteCreatorId: 42, connectedAccountIds: ["h-tt", "h-ig"] },
    { campaignId: "invo", remoteCreatorId: 42, connectedAccountIds: ["i-yt", "i-tt", "i-ig"] },
  ]);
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
