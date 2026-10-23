import {afterAll,expect,it,vi} from "vitest";
import {makeTestPrisma,resolveTestDatabaseUrl} from "./db";
process.env.DATABASE_URL=resolveTestDatabaseUrl();
const {prisma}=await import("@/lib/prisma");
const {removeConfirmedLiteEditingChannel}=await import("@/lib/discord/editing-entitlement");
const {disconnectDiscordIdentityLockClient}=await import("@/lib/discord/identity-lock");
const db=makeTestPrisma();const id="610000000000009981",guildId="610000000000009982",creatorRole="610000000000009983",channelId="610000000000009984",categoryId="610000000000009985";
afterAll(async()=>{vi.unstubAllGlobals();await db.discordMemberProvision.deleteMany({where:{guildId}});await db.user.deleteMany({where:{discordUserId:id}});await db.$disconnect();await prisma.$disconnect();await disconnectDiscordIdentityLockClient();});
it("aborts external work before the User transaction expires, including time spent waiting on its row lock",async()=>{
 process.env.DISCORD_CREATOR_ROLE_ID=creatorRole;process.env.DISCORD_EDITOR_ROLE_ID="610000000000009986";
 const user=await db.user.create({data:{email:"discord-deadline-test@example.invalid",role:"CREATOR",plan:"LITE",discordUserId:id}});
 const row=await db.discordMemberProvision.create({data:{guildId,discordUserId:id,editingChannelId:channelId}});let deletes=0;
 vi.stubGlobal("fetch",async(input:any,init:any)=>{const path=new URL(String(input)).pathname;
   if(init.method==="DELETE"){deletes++;return new Response(null,{status:204});}
   await new Promise<void>((resolve,reject)=>{const signal=init.signal as AbortSignal;if(signal.aborted)return reject(new Error("Aborted"));const timer=setTimeout(resolve,3800);signal.addEventListener("abort",()=>{clearTimeout(timer);reject(new Error("Aborted"));},{once:true});});
   const body=path.endsWith(`/members/${id}`)?{user:{id},roles:[creatorRole]}:path.endsWith("/roles")?[]:path.endsWith(`/guilds/${guildId}`)?{id:guildId,owner_id:"610000000000009987"}:{id:channelId,guild_id:guildId,type:0,name:"editing-fixture-9981",parent_id:categoryId,permission_overwrites:[{id,type:1,allow:"1024",deny:"0"}]};
   return new Response(JSON.stringify(body),{status:200});
 });
 let locked!:()=>void;const gotLock=new Promise<void>(resolve=>locked=resolve);
 const blocker=db.$transaction(async tx=>{await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id"=${user.id} FOR UPDATE`;locked();await new Promise(resolve=>setTimeout(resolve,6000));},{timeout:10000});await gotLock;
 const result=await removeConfirmedLiteEditingChannel({guildId,botToken:"synthetic",staffRoleIds:[],botUserId:null,creatorSupportCategoryId:null,creatorEditorChatCategoryId:categoryId},id,row.id,channelId);
 await blocker;expect(result.ok).toBe(false);expect(deletes).toBe(0);
 expect((await db.discordMemberProvision.findUniqueOrThrow({where:{id:row.id}})).editingChannelId).toBe(channelId);
});
