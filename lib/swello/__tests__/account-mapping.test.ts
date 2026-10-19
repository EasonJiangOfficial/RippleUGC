import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({
  tx: vi.fn(), campaign: vi.fn(), mappingList: vi.fn(), mappingGet: vi.fn(), mappingFind: vi.fn(), mappingCreate: vi.fn(), rotate: vi.fn(), cursorUpdate: vi.fn(),
  accountGet: vi.fn(), accountList: vi.fn(), accountCreate: vi.fn(), accountUpdate: vi.fn(), occupied: vi.fn(), connectCreate: vi.fn(), connectUpdate: vi.fn(), attribution: vi.fn(), legacyElsewhere: vi.fn(), absentNull: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {
  $transaction: f.tx, swelloCreatorMapping: { findMany: f.mappingList, updateMany: f.rotate },
} }));
import { syncVerifiedSwelloAccounts, verifySwelloCreatorMapping } from "../account-mapping";
import { swelloCreatorsSchema } from "../types";
import live from "./fixtures/swello-live-2026-10-19.json";
const now = new Date("2026-09-07T10:00:00Z");
const mapping = { id:"m1",remoteCreatorId:100,creatorUserId:"u1",campaignId:"c1",verifiedByUserId:"admin",updatedAt:now,revokedAt:null };
const account = { id:200, username:"renamed",platform:"instagram" as const,schedulable:true,unschedulable_reason:null as string | null,facebook_linked:true };
const remote = () => ({ data:{creators:[{id:100,name:"Untrusted name",status:"active",accounts:[account]}],unassigned_accounts:[]} });
const connected = { id:"a1",userId:"u1",campaignId:"c1",provider:"PARTNER",accessToken:"",providerAccountId:"200",platform:"INSTAGRAM",platformUserId:"partner:swello:200",username:"old",disconnectedAt:null };
const known = { id:"am1",creatorMappingId:"m1",platform:"INSTAGRAM",connectedAccount:connected };
beforeEach(() => {
  vi.resetAllMocks();
  f.cursorUpdate.mockResolvedValue(mapping);
  f.mappingList.mockResolvedValue([mapping]); f.mappingGet.mockResolvedValue(mapping); f.mappingFind.mockResolvedValue(null);
  f.mappingCreate.mockResolvedValue(mapping); f.rotate.mockResolvedValue({count:1});
  f.campaign.mockResolvedValue({id:"c1",userId:"u1",fulfilment:"BOOSTED",archivedAt:null,user:{role:"CREATOR",isCreatorEnabled:false}});
  f.accountGet.mockResolvedValue(null); f.occupied.mockResolvedValue(null); f.connectCreate.mockResolvedValue(connected);
  f.accountList.mockResolvedValue([]); f.legacyElsewhere.mockResolvedValue([]);
  f.tx.mockImplementation(async callback => callback({
    $queryRaw: vi.fn().mockResolvedValue([]),
    campaign:{findUnique:f.campaign},
    swelloCreatorMapping:{findUnique:f.mappingGet,findFirst:f.mappingFind,create:f.mappingCreate,update:f.cursorUpdate},
    swelloAccountMapping:{findUnique:f.accountGet,findMany:f.accountList,create:f.accountCreate,update:f.accountUpdate,updateMany:f.absentNull},
    connectedAccount:{findFirst:f.occupied,findMany:f.legacyElsewhere,create:f.connectCreate,update:f.connectUpdate},
    adminAccountConnection:{create:f.attribution},
  }));
});
const verify = () => verifySwelloCreatorMapping({remoteCreatorId:100,creatorUserId:"u1",campaignId:"c1",adminUserId:"admin"},remote());
describe("explicit Swello creator mapping", () => {
  it("records verified IDs and the acting admin, never matches the remote display name", async () => {
    await verify(); expect(f.mappingCreate).toHaveBeenCalledWith({data:{remoteCreatorId:100,creatorUserId:"u1",campaignId:"c1",verifiedByUserId:"admin"}});
    expect(f.tx.mock.calls[0][1]).toEqual({isolationLevel:"Serializable"});
  });
  it("requires the remote ID to actually exist", async () => {
    await expect(verifySwelloCreatorMapping({remoteCreatorId:999,creatorUserId:"u1",campaignId:"c1",adminUserId:"admin"},remote())).rejects.toMatchObject({reason:"REMOTE_CREATOR_MISSING"});
    expect(f.tx).not.toHaveBeenCalled();
  });
  it.each([{userId:"other"},{fulfilment:"NORMAL"},{archivedAt:now},{user:{role:"VA",isCreatorEnabled:true}}])("refuses unavailable or wrong-owner campaigns %j", async patch => {
    f.campaign.mockResolvedValue({id:"c1",userId:"u1",fulfilment:"BOOSTED",archivedAt:null,user:{role:"CREATOR"},...patch});
    await expect(verify()).rejects.toMatchObject({reason:"CAMPAIGN_UNAVAILABLE"}); expect(f.mappingCreate).not.toHaveBeenCalled();
  });
  it("replays only an identical active mapping", async () => {
    f.mappingFind.mockResolvedValue(mapping); expect(await verify()).toEqual(mapping); expect(f.mappingCreate).not.toHaveBeenCalled();
    f.mappingFind.mockResolvedValue({...mapping,creatorUserId:"other"}); await expect(verify()).rejects.toMatchObject({reason:"MAPPING_CONFLICT"});
    f.mappingFind.mockResolvedValue({...mapping,revokedAt:now}); await expect(verify()).rejects.toMatchObject({reason:"MAPPING_CONFLICT"});
  });
});
describe("verified account auto-import", () => {
  it("does not starve completed creator absence checks behind the global mapping cap", async () => {
    f.mappingList.mockResolvedValue(Array.from({length:50},(_,i)=>({...mapping,id:`m${i+1}`,remoteCreatorId:100+i})));
    f.mappingGet.mockResolvedValue({...mapping,lastSyncedAt:now});
    expect((await syncVerifiedSwelloAccounts({data:{creators:[],unassigned_accounts:[]}},now)).capped).toBe(true);
    expect(f.accountList).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({creatorMappingId:"m1"})}));
  });
  it("persists the linked flag only on Instagram and refuses standalone Facebook", async () => {
    await syncVerifiedSwelloAccounts(remote(),now);
    expect(f.accountCreate.mock.calls[0][0].data.facebookLinked).toBe(true);
    vi.clearAllMocks();
    const fb = remote(); fb.data.creators[0].accounts[0] = {...account,platform:"facebook" as never};
    expect((await syncVerifiedSwelloAccounts(fb,now)).counts).toEqual({unsupported_platform:1});
    expect(f.connectCreate).not.toHaveBeenCalled();
  });
  it.each([{has_more:true},{next_cursor:"more"},{partial:true}])("refuses partial creator snapshots before writes %j", async flags => {
    const feed=remote();Object.assign(feed.data,flags);
    await expect(syncVerifiedSwelloAccounts(feed,now)).rejects.toMatchObject({reason:"INCOMPLETE_SNAPSHOT"});
    expect(f.tx).not.toHaveBeenCalled();
  });
  it("refuses malformed Facebook flags and duplicate remote identities before writes", async () => {
    const bad=remote();bad.data.creators[0].accounts[0]={...account,facebook_linked:null as never};
    await expect(syncVerifiedSwelloAccounts(bad,now)).rejects.toThrow();
    const duplicate=remote();duplicate.data.creators[0].accounts.push({...account});
    await expect(syncVerifiedSwelloAccounts(duplicate,now)).rejects.toMatchObject({reason:"INCOMPLETE_SNAPSHOT"});
    expect(f.tx).not.toHaveBeenCalled();
  });
  it("creates one tokenless partner identity and its attribution; Facebook link creates no invented account", async () => {
    expect(await syncVerifiedSwelloAccounts(remote(),now)).toEqual({counts:{created:1},capped:false});
    expect(f.connectCreate).toHaveBeenCalledOnce(); expect(f.connectCreate.mock.calls[0][0].data).toMatchObject({platform:"INSTAGRAM",platformUserId:"partner:swello:200",providerAccountId:"200",accessToken:"",userId:"u1",campaignId:"c1"});
    expect(f.attribution.mock.calls[0][0].data.connectedByAdminId).toBe("admin");
  });
  it("keeps stable identity on rename and repeat; never recreates", async () => {
    f.accountGet.mockResolvedValue(known); await syncVerifiedSwelloAccounts(remote(),now);
    expect(f.connectCreate).not.toHaveBeenCalled(); expect(f.connectUpdate).toHaveBeenCalledWith({where:{id:"a1"},data:{username:"renamed"}});
  });
  it("does not rewrite an unchanged connected-account username", async () => {
    f.accountGet.mockResolvedValue({ ...known, connectedAccount: { ...connected, username: "renamed" } });
    expect((await syncVerifiedSwelloAccounts(remote(),now)).counts).toEqual({updated:1});
    expect(f.connectUpdate).not.toHaveBeenCalled();
  });
  it("retries the whole account transaction after one recognized write conflict", async () => {
    f.accountGet.mockResolvedValue(known);
    f.tx.mockRejectedValueOnce(Object.assign(new Error("conflict"), { code: "P2034" }));
    expect((await syncVerifiedSwelloAccounts(remote(),now)).counts).toEqual({updated:1});
    // Two account attempts plus the normal completed-creator absence check.
    expect(f.tx).toHaveBeenCalledTimes(3);
    expect(f.cursorUpdate).toHaveBeenCalledOnce();
  });
  it("retries the completed-creator absence check after one recognized write conflict", async () => {
    f.accountGet.mockResolvedValue(known);
    const real = f.tx.getMockImplementation()!;
    f.tx.mockImplementationOnce(real).mockRejectedValueOnce(Object.assign(new Error("conflict"), { code: "P2034" }));
    expect((await syncVerifiedSwelloAccounts(remote(),now)).counts).toEqual({updated:1});
    // One account attempt, then the absence check twice.
    expect(f.tx).toHaveBeenCalledTimes(3);
  });
  it("bounds persistent write-conflict retries and never retries unrelated errors", async () => {
    const conflict = Object.assign(new Error("conflict"), { code: "P2034" });
    f.tx.mockRejectedValue(conflict);
    await expect(syncVerifiedSwelloAccounts(remote(),now)).rejects.toBe(conflict);
    expect(f.tx).toHaveBeenCalledTimes(3);

    vi.clearAllMocks();
    f.mappingList.mockResolvedValue([mapping]);
    const unrelated = Object.assign(new Error("constraint"), { code: "P2002" });
    f.tx.mockRejectedValue(unrelated);
    await expect(syncVerifiedSwelloAccounts(remote(),now)).rejects.toBe(unrelated);
    expect(f.tx).toHaveBeenCalledOnce();
  });
  it.each([null,{...connected,disconnectedAt:now},{...connected,campaignId:null},{...connected,userId:"other"}])("does not revive or move detached accounts %j",async connectedAccount => {
    f.accountGet.mockResolvedValue({...known,connectedAccount});
    expect((await syncVerifiedSwelloAccounts(remote(),now)).counts).toEqual({disconnected:1});
    expect(f.connectCreate).not.toHaveBeenCalled(); expect(f.connectUpdate).not.toHaveBeenCalled();
  });
  it.each([{creatorMappingId:"other"},{platform:"TIKTOK"},{connectedAccount:{...connected,provider:"POST_FOR_ME",accessToken:"token"}}])("refuses identity changes %j",async patch => {
    f.accountGet.mockResolvedValue({...known,...patch}); expect((await syncVerifiedSwelloAccounts(remote(),now)).counts).toEqual({identity_conflict:1});
    expect(f.connectUpdate).not.toHaveBeenCalled();
  });
  it("refuses a mapping revoked or modified during the remote fetch",async () => {
    f.mappingGet.mockResolvedValue({...mapping,revokedAt:now}); expect((await syncVerifiedSwelloAccounts(remote(),now)).counts).toEqual({mapping_changed:1}); expect(f.connectCreate).not.toHaveBeenCalled();
  });
  it("rechecks campaign ownership in the write transaction",async () => {
    f.campaign.mockResolvedValue({userId:"other",fulfilment:"BOOSTED"}); expect((await syncVerifiedSwelloAccounts(remote(),now)).counts).toEqual({campaign_unavailable:1});
  });
  it("will not replace an occupied partner slot or match its handle",async () => {
    f.occupied.mockResolvedValue({id:"manual"}); expect((await syncVerifiedSwelloAccounts(remote(),now)).counts).toEqual({slot_taken:1});
    expect(f.occupied.mock.calls[0][0].where.accessToken).toBe(""); expect(f.connectCreate).not.toHaveBeenCalled();
  });
  it("stores unschedulability separately, without OAuth expiry or disconnect writes",async () => {
    f.accountGet.mockResolvedValue(known); const snapshot=remote(); snapshot.data.creators[0].accounts[0]={...account,schedulable:false,unschedulable_reason:"warming"};
    await syncVerifiedSwelloAccounts(snapshot,now); expect(f.accountUpdate.mock.calls[0][0].data).toMatchObject({schedulable:false,unschedulableReason:"warming"});
    expect(f.connectUpdate.mock.calls[0][0].data).toEqual({username:"renamed"});
  });
  it("rotates completed/missing mappings so a large account-link wave cannot starve",async () => {
    await syncVerifiedSwelloAccounts({data:{creators:[],unassigned_accounts:[]}},now);
    expect(f.rotate).toHaveBeenCalledWith({where:{id:"m1",updatedAt:now},data:{lastSyncedAt:now}});
    expect(f.mappingList.mock.calls[0][0].orderBy[0]).toEqual({lastSyncedAt:{sort:"asc",nulls:"first"}});
    expect(f.connectCreate).not.toHaveBeenCalled();
  });
});

it("caps a tick without rotating an unprocessed creator out of the next batch", async () => {
  f.mappingList.mockResolvedValue([mapping, { ...mapping, id: "m2", remoteCreatorId: 101 }]);
  const snapshot = remote(); snapshot.data.creators.push({ ...snapshot.data.creators[0], id: 101, accounts: [{ ...account, id: 201 }] });
  expect(await syncVerifiedSwelloAccounts(snapshot, now, { maxAccounts: 1, maxDurationMs: 120_000 })).toEqual({ counts: { created: 1 }, capped: true });
  expect(f.connectCreate).toHaveBeenCalledOnce(); expect(f.rotate).toHaveBeenCalledOnce();
});


it("makes forward progress when every account exceeds a tiny per-tick wall-time budget", async () => {
  let clock = 0;
  const clockSpy = vi.spyOn(Date, "now").mockImplementation(() => clock);
  let progress = { ...mapping, lastSyncedAccountId: null as number | null };
  const visited: number[] = [];
  f.mappingList.mockImplementation(async () => [progress]);
  f.mappingGet.mockImplementation(async () => progress);
  f.cursorUpdate.mockImplementation(async args => { progress = { ...progress, ...args.data }; return progress; });
  f.accountGet.mockImplementation(async args => { visited.push(args.where.remoteAccountId); clock += 11; return null; });
  const snapshot: Parameters<typeof syncVerifiedSwelloAccounts>[0] = remote();
  snapshot.data.creators[0].accounts.push({ ...account, id: 201, platform: "youtube" });
  try {
    await syncVerifiedSwelloAccounts(snapshot, now, { maxAccounts: 100, maxDurationMs: 10 });
    await syncVerifiedSwelloAccounts(snapshot, now, { maxAccounts: 100, maxDurationMs: 10 });
    expect(visited).toEqual([200, 201]);
  } finally { clockSpy.mockRestore(); }
});

it("cannot rewind a cursor advanced by another worker even within the same timestamp", async () => {
  f.mappingList.mockResolvedValue([{ ...mapping, lastSyncedAccountId: 199 }]);
  f.mappingGet.mockResolvedValue({ ...mapping, lastSyncedAccountId: 200 });
  expect(await syncVerifiedSwelloAccounts(remote(), now)).toEqual({ counts: { mapping_changed: 1 }, capped: true });
  expect(f.cursorUpdate).not.toHaveBeenCalled(); expect(f.rotate).not.toHaveBeenCalled();
});

it("advances past an unavailable campaign without importing or reviving anything", async () => {
  f.campaign.mockResolvedValue({ userId: "u1", fulfilment: "BOOSTED", archivedAt: now });
  expect((await syncVerifiedSwelloAccounts(remote(), now)).counts).toEqual({ campaign_unavailable: 1 });
  expect(f.cursorUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: { lastSyncedAccountId: 200 } }));
  expect(f.connectCreate).not.toHaveBeenCalled(); expect(f.connectUpdate).not.toHaveBeenCalled();
});

describe("trial reel eligibility and Snapchat (live 2026-10-19 rows)", () => {
  // Creator 42's and 58's live account rows, parsed exactly as the sync tick does.
  const liveSnapshot = () => swelloCreatorsSchema.parse({ data: { creators: [{ id: 100, name: "Kent", status: "active", accounts: live.creatorAccounts }], unassigned_accounts: [] } });
  const createdBy = (remoteAccountId: number) => f.accountCreate.mock.calls.map(c => c[0].data).find(d => d.remoteAccountId === remoteAccountId);

  it("stores trialReelEligible true/false on Instagram and null elsewhere, importing SNAPCHAT on a non-shared deal", async () => {
    await syncVerifiedSwelloAccounts(liveSnapshot(), now);
    expect(createdBy(749)).toMatchObject({ platform: "INSTAGRAM", trialReelEligible: true, facebookLinked: true });
    expect(createdBy(682)).toMatchObject({ platform: "INSTAGRAM", trialReelEligible: false });
    expect(createdBy(590)).toMatchObject({ platform: "TIKTOK", trialReelEligible: null, facebookLinked: null });
    expect(createdBy(747)).toMatchObject({ platform: "SNAPCHAT", trialReelEligible: null, facebookLinked: null, schedulable: true });
    expect(f.connectCreate.mock.calls.map(c => c[0].data).find(d => d.platformUserId === "partner:swello:747")).toMatchObject({ platform: "SNAPCHAT", username: "kenthustles", provider: "PARTNER", accessToken: "" });
  });

  it("an Instagram row without the flag stores null, never false", async () => {
    const snapshot = remote(); snapshot.data.creators[0].accounts[0] = { ...account };
    await syncVerifiedSwelloAccounts(snapshot, now);
    expect(f.accountCreate.mock.calls[0][0].data.trialReelEligible).toBeNull();
  });

  it("refreshes trialReelEligible on a known Instagram account", async () => {
    f.accountGet.mockResolvedValue(known);
    const snapshot = remote(); snapshot.data.creators[0].accounts[0] = { ...account, trial_reel_eligible: true } as typeof account;
    await syncVerifiedSwelloAccounts(snapshot, now);
    expect(f.accountUpdate.mock.calls[0][0].data).toMatchObject({ trialReelEligible: true, facebookLinked: true });
  });

  it("nulls trialReelEligible with facebookLinked when the Instagram account leaves the feed", async () => {
    f.mappingGet.mockResolvedValue({ ...mapping, lastSyncedAt: now });
    f.accountList.mockResolvedValue([{ id: "am9", remoteAccountId: 749, connectedAccount: { ...connected, id: "a9", providerAccountId: "749", platformUserId: "partner:swello:749" } }]);
    await syncVerifiedSwelloAccounts({ data: { creators: [], unassigned_accounts: [] } }, now);
    expect(f.absentNull).toHaveBeenCalledOnce();
    expect(f.absentNull.mock.calls[0][0].data).toEqual({ facebookLinked: null, trialReelEligible: null, observedAt: now });
  });

  it("a shared creator (two deals) never auto-imports its Snapchat account", async () => {
    f.mappingFind.mockResolvedValue({ id: "m2" });
    const snapshot = liveSnapshot(); snapshot.data.creators[0].accounts = snapshot.data.creators[0].accounts.filter(a => a.platform === "snapchat");
    expect((await syncVerifiedSwelloAccounts(snapshot, now)).counts).toEqual({ shared_creator: 1 });
    expect(f.connectCreate).not.toHaveBeenCalled();
  });
});
