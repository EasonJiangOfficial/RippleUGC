import { afterAll, expect, it, vi } from "vitest";
import { makeTestPrisma, resolveTestDatabaseUrl } from "./db";
const remote = vi.hoisted(() => ({ channels: [] as any[], creates: 0, deletes: 0, roleWrites: [] as string[], pauseRead: null as null | (() => Promise<void>) }));
vi.mock("@/lib/discord/rest", async original => ({
  ...await original<typeof import("@/lib/discord/rest")>(),
  listGuildChannels: async () => ({ok:true,value:remote.channels}),
  createGuildChannel: async (_token:string,guildId:string,payload:any) => { const id=String(BigInt("700000000000000000")+BigInt(++remote.creates));remote.channels.push({...payload,id,guild_id:guildId});return{ok:true,value:{id}}; },
  addGuildMemberRole: async (_t:string,_g:string,_u:string,role:string)=>{remote.roleWrites.push("add:"+role);return{ok:true,value:null};},
  removeGuildMemberRole: async (_t:string,_g:string,_u:string,role:string)=>{remote.roleWrites.push("remove:"+role);return{ok:true,value:null};},
  postChannelMessage: async()=>({ok:true,value:{id:"message"}}),
  fetchChannel: async (_token:string,id:string)=>{if(remote.pauseRead)await remote.pauseRead();const c=remote.channels.find(c=>c.id===id);return c?{ok:true,value:c}:{ok:false,failure:{kind:"not_found",message:"missing"}};},
  deleteChannel: async (_token:string,id:string)=>{remote.deletes++;remote.channels=remote.channels.filter(c=>c.id!==id);return{ok:true,value:null};},
  fetchGuild: async()=>({ok:true,value:{owner_id:"999999999999999999"}}),
  fetchGuildMember: async(_token:string,_guild:string,id:string)=>({ok:true,value:{user:{id},roles:["444444444444444444"]}}),
  fetchGuildRoles: async()=>({ok:true,value:[]}),
  putChannelRoleOverwrite: async()=>({ok:true,value:null}),
}));
process.env.DATABASE_URL=resolveTestDatabaseUrl();
process.env.DISCORD_CREATOR_ROLE_ID="444444444444444444";
process.env.DISCORD_EDITOR_ROLE_ID="555555555555555555";
const db=makeTestPrisma();
const {prisma}=await import("@/lib/prisma");
const {withDiscordIdentityLock,disconnectDiscordIdentityLockClient}=await import("@/lib/discord/identity-lock");
const {provisionMemberChannels}=await import("@/lib/discord/provisioning");
const {removeConfirmedLiteEditingChannel}=await import("@/lib/discord/editing-entitlement");
const config={guildId:"111111111111111111",botToken:"disposable",staffRoleIds:[],botUserId:null,creatorSupportCategoryId:"222222222222222222",creatorEditorChatCategoryId:"333333333333333333"};
const ids=["600000000000000001","600000000000000002","600000000000000003","600000000000000004","600000000000000005"];
afterAll(async()=>{await db.discordMemberProvision.deleteMany({where:{guildId:config.guildId}});await db.user.deleteMany({where:{discordUserId:{in:ids}}});await db.$disconnect();await prisma.$disconnect();await disconnectDiscordIdentityLockClient();});
const trialData=(id:string)=>({email:`discord-lock-${id}@example.invalid`,discordUserId:id,role:"CREATOR" as const,creatorTrialOfferAt:new Date(),creatorTrialAcceptedAt:new Date()});
it("eight concurrent reconnects create exactly one support and one trial editing room; replay creates none",async()=>{
 const id=ids[0];await db.user.create({data:trialData(id)});
 const member={user:{id,username:"fixture"},roles:["444444444444444444"]};
 await Promise.all(Array.from({length:8},()=>provisionMemberChannels(config,member)));
 expect(remote.creates).toBe(2);const row=await db.discordMemberProvision.findUniqueOrThrow({where:{guildId_discordUserId:{guildId:config.guildId,discordUserId:id}}});
 expect(row.supportChannelId).toBeTruthy();expect(row.editingChannelId).toBeTruthy();
 await provisionMemberChannels(config,member);expect(remote.creates).toBe(2);
});
it("unlinked deletion excludes a concurrent OAuth link until deletion completes, then trial reconnect rebuilds once",async()=>{
 const id=ids[1];const channelId="800000000000000002";const row=await db.discordMemberProvision.create({data:{guildId:config.guildId,discordUserId:id,editingChannelId:channelId}});
 remote.channels.push({id:channelId,guild_id:config.guildId,type:0,name:"editing-fixture-0002",parent_id:config.creatorEditorChatCategoryId,permission_overwrites:[{id,type:1,allow:"1024",deny:"0"}]});
 let entered!:()=>void;const enteredPromise=new Promise<void>(resolve=>entered=resolve);let release!:()=>void;const blocked=new Promise<void>(resolve=>release=resolve);
 remote.pauseRead=async()=>{entered();await blocked;};
 const removal=removeConfirmedLiteEditingChannel(config,id,row.id,channelId);await enteredPromise;
 let linked=false;const linking=withDiscordIdentityLock(id,async()=>{await db.user.create({data:trialData(id)});linked=true;});
 await new Promise(resolve=>setTimeout(resolve,50));expect(linked).toBe(false);release();expect(await removal).toEqual({ok:true,value:true});await linking;remote.pauseRead=null;
 expect(remote.channels.some(c=>c.id===channelId)).toBe(false);
 const before=remote.creates;await provisionMemberChannels(config,{user:{id,username:"fixture"},roles:["444444444444444444"]});expect(remote.creates-before).toBe(2);
});
it("a completed concurrent link to an active trial prevents later cleanup; nested identity locks are reentrant",async()=>{
 const id=ids[2];const channelId="800000000000000003";const row=await db.discordMemberProvision.create({data:{guildId:config.guildId,discordUserId:id,editingChannelId:channelId}});
 await withDiscordIdentityLock(id,()=>withDiscordIdentityLock(id,async()=>{await db.user.create({data:trialData(id)});}));
 const before=remote.deletes;expect(await removeConfirmedLiteEditingChannel(config,id,row.id,channelId)).toEqual({ok:true,value:false});expect(remote.deletes).toBe(before);
});

it("adopts a successful Discord create after the local persistence transaction fails",async()=>{
 const id=ids[3];await db.user.create({data:trialData(id)});
 const run=()=>provisionMemberChannels(config,{user:{id,username:"crash"},roles:["444444444444444444"]});
 const actual=prisma.$transaction.bind(prisma);let fail=true;
 const spy=vi.spyOn(prisma,"$transaction").mockImplementation(((operation:any,options:any)=>actual(async(tx:any)=>operation(new Proxy(tx,{get(target,key){
  if(key==="discordMemberProvision")return {...target.discordMemberProvision,update:async(args:any)=>{if(fail&&args.data.supportChannelId){fail=false;throw new Error("injected local persist failure");}return target.discordMemberProvision.update(args);}};
  return Reflect.get(target,key);
 }})),options)) as any);
 const before=remote.creates;
 try{await expect(run()).rejects.toThrow("injected local persist failure");}finally{spy.mockRestore();}
 expect(remote.creates-before).toBe(1);
 expect((await db.discordMemberProvision.findUniqueOrThrow({where:{guildId_discordUserId:{guildId:config.guildId,discordUserId:id}}})).supportChannelId).toBeNull();
 await run();expect(remote.creates-before).toBe(2);await run();expect(remote.creates-before).toBe(2);
});
it("a stale paid decision cannot create an editing room after downgrade",async()=>{
 const id=ids[4];await db.user.create({data:{...trialData(id),creatorTrialCompletedAt:new Date(),plan:"LITE"}});
 const row=await db.discordMemberProvision.create({data:{guildId:config.guildId,discordUserId:id}});
 const {createOwnedChannel}=await import("@/lib/discord/create-owned-channel");const {buildChannelCreatePayload}=await import("@/lib/discord/channel-plan");const before=remote.creates;
 expect(await withDiscordIdentityLock(id,()=>createOwnedChannel(config,id,row.id,"editingChannelId",false,buildChannelCreatePayload({kind:"editing",guildId:config.guildId,discordUserId:id,displayName:"stale",staffRoleIds:[],categoryId:config.creatorEditorChatCategoryId})))).toEqual({ok:true,value:null});
 expect(remote.creates).toBe(before);
});

it("ten distinct identity operations leave the application connection pool available",async()=>{
 const values=await Promise.all(Array.from({length:10},(_,i)=>withDiscordIdentityLock(`pool-test-${i}`,async()=>{
   await prisma.$executeRaw`SELECT pg_sleep(0.05)`;
   return prisma.user.count({where:{discordUserId:{in:ids}}});
 })));
 expect(values).toHaveLength(10);expect(values.every(v=>v===5)).toBe(true);
});

it("rejects a stale editor map before role grants, then recognizes a real HEAD_EDITOR",async()=>{
 const id=ids[4], member={user:{id,username:"staff"},roles:["444444444444444444"]};
 const before=remote.roleWrites.length;
 await provisionMemberChannels(config,member,new Date(),new Map([[id,"stale-editor"]]));
 expect(remote.roleWrites.slice(before)).not.toContain("add:555555555555555555");
 const owner=await db.user.findUniqueOrThrow({where:{discordUserId:ids[0]}});const editor=await db.user.findUniqueOrThrow({where:{discordUserId:id}});
 await db.brandTeamMember.create({data:{brandId:owner.id,userId:editor.id,role:"HEAD_EDITOR"}});
 process.env.DISCORD_EDITOR_CATEGORY_ID="666666666666666666";
 await provisionMemberChannels(config,member,new Date(),new Map());
 const row=await db.discordMemberProvision.findUniqueOrThrow({where:{guildId_discordUserId:{guildId:config.guildId,discordUserId:id}}});
 const room=remote.channels.find(c=>c.id===row.editingChannelId);expect(room.name).toBe("editor-staff-0005");expect(room.parent_id).toBe("666666666666666666");
 expect(room.permission_overwrites.some((o:any)=>o.id==="555555555555555555")).toBe(false);
 expect(remote.roleWrites.slice(before)).toContain("add:555555555555555555");
});
