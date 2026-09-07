import { beforeEach, describe, expect, it, vi } from "vitest";
const f=vi.hoisted(()=>({user:vi.fn(),fetch:vi.fn(),put:vi.fn(),lock:vi.fn()}));
vi.mock("@/lib/prisma",()=>({prisma:{$transaction:async(fn:(tx:unknown)=>unknown)=>fn({$queryRaw:f.lock,user:{findFirst:f.user}})}}));
vi.mock("../rest",()=>({fetchChannel:f.fetch,putChannelRoleOverwrite:f.put}));
import {ensureEligibleEditingRole} from "../editing-entitlement";
const config={guildId:"111111111111111111",botToken:"test",creatorSupportCategoryId:"222222222222222222",creatorEditorChatCategoryId:"333333333333333333",botUserId:null,staffRoleIds:[]};
const editor="444444444444444444";
const room={id:"channel",name:"editing-test-d1",guild_id:config.guildId,parent_id:config.creatorEditorChatCategoryId,type:0,permission_overwrites:[{id:"d1",type:1,allow:"1024",deny:"0"},{id:"other",type:1,allow:"16",deny:"0"},{id:editor,type:0,allow:"16",deny:"5120"}]};
beforeEach(()=>{vi.clearAllMocks();process.env.DISCORD_EDITOR_ROLE_ID=editor;f.user.mockResolvedValue({role:"CREATOR",plan:"LITE",creatorTrialAcceptedAt:new Date()});f.fetch.mockResolvedValue({ok:true,value:room});f.put.mockResolvedValue({ok:true,value:null})});
describe("Editor role additive private-room access",()=>{
 it("adds view/send/history preserving other allow/deny bits and every unrelated overwrite",async()=>{
  expect(await ensureEligibleEditingRole(config,"d1","channel")).toEqual({ok:true,value:true});
  expect(f.put).toHaveBeenCalledWith("test","channel",editor,String(BigInt(16)|BigInt(1024)|BigInt(2048)|BigInt(65536)),"4096");
  expect(room.permission_overwrites[1]).toEqual({id:"other",type:1,allow:"16",deny:"0"});
 });
 it("makes an already-correct role a no-op",async()=>{
  f.fetch.mockResolvedValue({ok:true,value:{...room,permission_overwrites:[room.permission_overwrites[0],{id:editor,type:0,allow:"68608",deny:"0"}]}});
  expect(await ensureEligibleEditingRole(config,"d1","channel")).toEqual({ok:true,value:false});expect(f.put).not.toHaveBeenCalled();
 });
 it("does not add access to ineligible, support or staff channels",async()=>{
  f.user.mockResolvedValue({role:"CREATOR",plan:"MAX"});expect((await ensureEligibleEditingRole(config,"d1","channel")).ok).toBe(true);expect(f.fetch).not.toHaveBeenCalled();
  f.user.mockResolvedValue({role:"CREATOR",plan:"LITE",creatorTrialAcceptedAt:new Date()});f.fetch.mockResolvedValue({ok:true,value:{...room,parent_id:config.creatorSupportCategoryId}});await ensureEligibleEditingRole(config,"d1","channel");expect(f.put).not.toHaveBeenCalled();
 });
});

vi.mock("@/lib/discord/identity-lock", () => ({ withDiscordIdentityLock: async (_id: string, fn: () => Promise<unknown>) => fn(), withDiscordRequestDeadline: async (_ms:number, fn:()=>Promise<unknown>)=>fn(), discordIdentitySignal: () => undefined }));
