import { beforeEach, describe, expect, it, vi } from "vitest";
const f=vi.hoisted(()=>({upsert:vi.fn(),update:vi.fn(),remove:vi.fn(),eligible:vi.fn(),lite:vi.fn()}));
vi.mock("@/lib/prisma",()=>({prisma:{discordMemberProvision:{upsert:f.upsert,update:f.update}}}));
vi.mock("../editing-entitlement",()=>({ensureEligibleEditingRole:vi.fn(async()=>({ok:true,value:false})),loadEditingEligibleDiscordIds:f.eligible,loadConfirmedLiteDiscordIds:f.lite,removeConfirmedLiteEditingChannel:f.remove}));
import { provisionMemberChannels } from "../provisioning";
const config={guildId:"111111111111111111",botToken:"test",staffRoleIds:[],botUserId:null,creatorSupportCategoryId:"222222222222222222",creatorEditorChatCategoryId:"333333333333333333"};
const member={user:{id:"d1",username:"creator"},roles:[]};
const row={id:"r1",discordUserId:"d1",supportChannelId:"support",editingChannelId:"editing",provisionedAt:new Date(),failedAttempts:0,lastError:null};
beforeEach(()=>{vi.resetAllMocks();f.upsert.mockResolvedValue({...row});f.remove.mockResolvedValue({ok:true,value:true});});
describe("Lite cleanup from provisioning",()=>{
  it("removes a confirmed Lite client room and reports the bounded removal",async()=>{
    const result=await provisionMemberChannels(config,member,new Date(),new Map(),0,null,new Set(),new Set(["d1"]));
    expect(result).toMatchObject({status:"already",editingChannelRemoved:true});expect(f.remove).toHaveBeenCalledWith(config,"d1","r1","editing");
  });
  it("preserves the room when eligibility was merely unknown",async()=>{
    await provisionMemberChannels(config,member,new Date(),new Map(),0,null,new Set(),new Set());expect(f.remove).not.toHaveBeenCalled();
  });
  it("never removes an editor's own private room",async()=>{
    await provisionMemberChannels(config,member,new Date(),new Map([["d1","u1"]]),0,null,new Set(),new Set(["d1"]));expect(f.remove).not.toHaveBeenCalled();
  });
  it("propagates Discord rate-limit failures to stop the sweep",async()=>{
    const failure={kind:"rate_limited",retryAfterMs:1000,global:true,message:"wait"};f.remove.mockResolvedValue({ok:false,failure});
    expect(await provisionMemberChannels(config,member,new Date(),new Map(),0,null,new Set(),new Set(["d1"]))).toMatchObject({status:"failed",failure});
  });
});
