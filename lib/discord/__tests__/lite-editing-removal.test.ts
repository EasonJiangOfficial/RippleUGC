import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ guild: vi.fn(), member: vi.fn(), roles: vi.fn(), lock: vi.fn(), staff: vi.fn(), user: vi.fn(), row: vi.fn(), clear: vi.fn(), fetch: vi.fn(), remove: vi.fn(), tx: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: f.tx } }));
vi.mock("../rest", () => ({ fetchGuild:f.guild, fetchGuildMember:f.member, fetchGuildRoles:f.roles, fetchChannel: f.fetch, deleteChannel: f.remove }));
import { removeConfirmedLiteEditingChannel } from "../editing-entitlement";
const config = { guildId: "111111111111111111", botToken: "test", creatorSupportCategoryId: "222222222222222222", creatorEditorChatCategoryId: "333333333333333333", botUserId: null, staffRoleIds: [] };
const user = { id: "u1", role: "CREATOR", isCreatorEnabled: false, plan: "LITE", trialDecisionMade: true, trialEndsAt: null, stripeSubscriptionId: "sub", creatorTrialGrantedAt: null };
const row = { id: "r1", guildId: config.guildId, discordUserId: "d1", supportChannelId: "support", editingChannelId: "editing" };
const room = { id: "editing", guild_id: config.guildId, parent_id: config.creatorEditorChatCategoryId, type: 0, name:"editing-creator-d1", permission_overwrites: [{id:"d1",type:1,allow:"1024",deny:"0"}] };
const run = () => removeConfirmedLiteEditingChannel(config, "d1", "r1", "editing");
beforeEach(() => {
  vi.resetAllMocks();
  process.env.DISCORD_CREATOR_ROLE_ID="444444444444444444";
  f.guild.mockResolvedValue({ok:true,value:{id:config.guildId,owner_id:"owner"}});
  f.member.mockResolvedValue({ok:true,value:{user:{id:"d1"},roles:["444444444444444444"]}});
  f.roles.mockResolvedValue({ok:true,value:[]});
  f.tx.mockImplementation((callback) => callback({ $queryRaw: f.lock, brandTeamMember: { findFirst: f.staff }, user: { findFirst: f.user }, discordMemberProvision: { findUnique: f.row, updateMany: f.clear } }));
  f.lock.mockResolvedValue([{id:"u1"}]);
  f.staff.mockResolvedValue(null);
  f.user.mockResolvedValue({...user}); f.row.mockResolvedValue({...row});
  f.fetch.mockResolvedValue({ok:true,value:{...room}}); f.remove.mockResolvedValue({ok:true,value:true}); f.clear.mockResolvedValue({count:1});
});
describe("Lite client editing channel removal", () => {
  it("locks the entitlement before reading it, deletes only editing, then clears its exact reference", async () => {
    expect(await run()).toEqual({ok:true,value:true});
    expect(f.lock.mock.invocationCallOrder[0]).toBeLessThan(f.user.mock.invocationCallOrder[0]);
    expect(f.remove).toHaveBeenCalledWith("test", "editing");
    expect(f.clear).toHaveBeenCalledWith({where:{id:"r1",guildId:config.guildId,discordUserId:"d1",editingChannelId:"editing"},data:{editingChannelId:null}});
  });
  it("preserves a creator newly promoted to editor after the sweep snapshot", async () => {
    f.staff.mockResolvedValue({id:"staff-membership"});
    expect(await run()).toEqual({ok:true,value:false});
    expect(f.lock.mock.invocationCallOrder[1]).toBeLessThan(f.staff.mock.invocationCallOrder[0]);
    expect(f.fetch).not.toHaveBeenCalled(); expect(f.remove).not.toHaveBeenCalled();
  });
  it("preserves a user whose creator capability was removed", async () => {
    f.user.mockResolvedValue({...user,role:"BRAND",isCreatorEnabled:false});
    expect(await run()).toEqual({ok:true,value:false}); expect(f.remove).not.toHaveBeenCalled();
  });
  it.each(["ADMIN"])("preserves %s after a stale candidate read", async (plan) => {
    f.user.mockResolvedValue({...user,plan}); expect(await run()).toEqual({ok:true,value:false}); expect(f.remove).not.toHaveBeenCalled();
  });
  it("removes a positively identified unlinked creator under the shared identity lock", async () => {
    f.user.mockResolvedValue(null);
    expect(await run()).toEqual({ok:true,value:true});
    expect(f.member).toHaveBeenCalled(); expect(f.remove).toHaveBeenCalled(); expect(f.clear).toHaveBeenCalled();
  });
  it("still removes a linked unchosen legacy Lite creator", async () => {
    f.user.mockResolvedValue({...user,trialDecisionMade:false});
    expect(await run()).toEqual({ok:true,value:true});
  });
  it.each([{guild_id:"other"},{parent_id:config.creatorSupportCategoryId},{parent_id:"editor-admin"},{type:4},{permission_overwrites:[]}])("refuses wrong guild, support/admin/category or owner mismatch %j", async (patch) => {
    f.fetch.mockResolvedValue({ok:true,value:{...room,...patch}}); expect(await run()).toEqual({ok:true,value:false}); expect(f.remove).not.toHaveBeenCalled(); expect(f.clear).not.toHaveBeenCalled();
  });
  it("preserves a changed reference and shared support reference", async () => {
    f.row.mockResolvedValue({...row,editingChannelId:"new"}); expect(await run()).toEqual({ok:true,value:false});
    f.row.mockResolvedValue({...row,supportChannelId:"editing"}); expect(await run()).toEqual({ok:true,value:false}); expect(f.remove).not.toHaveBeenCalled();
  });
  it("clears an already missing channel without another DELETE", async () => {
    f.fetch.mockResolvedValue({ok:false,failure:{kind:"not_found",message:"missing"}}); expect(await run()).toEqual({ok:true,value:true}); expect(f.remove).not.toHaveBeenCalled(); expect(f.clear).toHaveBeenCalledOnce();
  });
  it.each(["forbidden", "rate_limited", "unavailable"])("preserves the reference for retry on %s", async (kind) => {
    const failure={kind,message:"retry",retryAfterMs:1000,global:false}; f.remove.mockResolvedValue({ok:false,failure}); expect(await run()).toEqual({ok:false,failure}); expect(f.clear).not.toHaveBeenCalled();
  });
  it("preserves an active accepted rollout trial even with a stored Lite plan", async () => {
    f.user.mockResolvedValue({...user,creatorTrialAcceptedAt:new Date(),creatorTrialCompletedAt:null});
    expect(await run()).toEqual({ok:true,value:false}); expect(f.remove).not.toHaveBeenCalled();
  });
  it("removes the room while a rollout offer remains unaccepted", async () => {
    f.user.mockResolvedValue({...user,creatorTrialOfferAt:new Date(),creatorTrialAcceptedAt:null,creatorTrialCompletedAt:null});
    expect(await run()).toEqual({ok:true,value:true});
  });
  it("removes after an accepted trial is completed with a Lite decision", async () => {
    f.user.mockResolvedValue({...user,creatorTrialAcceptedAt:new Date(Date.now()-86400000),creatorTrialCompletedAt:new Date()});
    expect(await run()).toEqual({ok:true,value:true});
  });
  it("does not delete on failed plan read", async () => {
    f.user.mockRejectedValue(new Error("db down")); expect((await run()).ok).toBe(false); expect(f.fetch).not.toHaveBeenCalled(); expect(f.remove).not.toHaveBeenCalled();
  });
  it("recovers a DB failure after Discord deletion on the next tick", async () => {
    f.clear.mockRejectedValueOnce(new Error("commit unavailable")); expect((await run()).ok).toBe(false);
    f.fetch.mockResolvedValue({ok:false,failure:{kind:"not_found",message:"missing"}}); expect(await run()).toEqual({ok:true,value:true}); expect(f.remove).toHaveBeenCalledOnce();
  });
});


it("preserves a new-price paid purchase even before the completed marker existed", async () => {
  f.user.mockResolvedValue({...user,plan:"PRO",stripeSubscriptionId:"sub_new",stripePriceId:"price_1U4ZLzFDeEerKtlLd6oFkqIb"});
  expect(await run()).toEqual({ok:true,value:false}); expect(f.remove).not.toHaveBeenCalled();
});
it("keeps unknown, staff and privileged live Discord members", async () => {
  f.member.mockResolvedValue({ok:false,failure:{kind:"not_found"}});
  expect(await run()).toEqual({ok:true,value:false});
  f.member.mockResolvedValue({ok:true,value:{user:{id:"d1"},roles:["444444444444444444","admin"]}});
  f.roles.mockResolvedValue({ok:true,value:[{id:"admin",permissions:"8"}]});
  expect(await run()).toEqual({ok:true,value:false}); expect(f.remove).not.toHaveBeenCalled();
});
it("keeps a live member without the creator role", async () => {
  f.member.mockResolvedValue({ok:true,value:{user:{id:"d1"},roles:["999999999999999999"]}});
  expect(await run()).toEqual({ok:true,value:false}); expect(f.remove).not.toHaveBeenCalled(); expect(f.clear).not.toHaveBeenCalled();
});
it.each(["roles","guild"] as const)("keeps when the live %s read fails", async (read) => {
  f[read].mockResolvedValue({ok:false,failure:{kind:"unavailable",message:"down"}});
  expect(await run()).toEqual({ok:true,value:false}); expect(f.remove).not.toHaveBeenCalled(); expect(f.clear).not.toHaveBeenCalled();
});
it("dry run validates but never deletes or clears", async () => {
  expect(await removeConfirmedLiteEditingChannel(config,"d1","r1","editing",{dryRun:true})).toEqual({ok:true,value:true});
  expect(f.remove).not.toHaveBeenCalled(); expect(f.clear).not.toHaveBeenCalled();
});
it("rechecks a new accepted trial after Discord reads before deletion", async () => {
  f.user.mockResolvedValueOnce(user).mockResolvedValue({...user,creatorTrialAcceptedAt:new Date()});
  expect(await run()).toEqual({ok:true,value:false});expect(f.remove).not.toHaveBeenCalled();
});

it("skips a missing lock row even if an OAuth link appears before the user read", async () => {
  f.lock.mockResolvedValue([]);
  f.user.mockResolvedValue({...user});
  expect(await run()).toEqual({ok:true,value:false});
  expect(f.user).toHaveBeenCalled();
  expect(f.remove).not.toHaveBeenCalled(); expect(f.clear).not.toHaveBeenCalled();
});

vi.mock("@/lib/discord/identity-lock", () => ({ withDiscordIdentityLock: async (_id: string, fn: () => Promise<unknown>) => fn(), withDiscordRequestDeadline: async (_ms:number, fn:()=>Promise<unknown>)=>fn(), discordIdentitySignal: () => undefined }));
