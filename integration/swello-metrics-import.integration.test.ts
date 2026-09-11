import { beforeEach, afterAll, expect, it, vi } from "vitest";
const swelloSwitch = vi.hoisted(() => ({ enabled: true }));
/**
 * ⛳ MOVED TO THE NEW RULING (2026-09-11). The Swello gate is ONE admin kill
 * switch, `SiteSettings.swelloEnabled`, not the five `SWELLO_*_ENABLED` env
 * flags this file used to stub. Owner: *"have a kill switch on admin dashboard
 * not set as an env"*. `importOriginal` is spread so every other site-settings
 * reader in this graph stays real. `SWELLO_API_KEY` is untouched: a credential
 * stays in the environment and is still exercised separately from the switch.
 */
vi.mock("@/lib/site-settings", async importOriginal => ({
  ...(await importOriginal<typeof import("@/lib/site-settings")>()),
  getSwelloEnabled: vi.fn(async () => swelloSwitch.enabled),
}));

import { createHash } from "node:crypto";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async () => ({ prisma: (await import("./db")).makeTestPrisma() }));
import { prisma as appDb } from "@/lib/prisma";
import { canonicalSwelloRequest } from "@/lib/swello/operation-journal";
import { importSwelloPostMetrics } from "@/lib/swello/metrics-import";
import { syncSwelloMetrics } from "@/lib/swello/metrics-sync";
import * as snapshots from "@/lib/analytics/view-snapshots";
import type { SwelloPost } from "@/lib/swello/types";
const db = makeTestPrisma(), prefix = "swello-metrics-fixture";
const ids = { user: prefix, campaign: `${prefix}-campaign`, creator: `${prefix}-creator`, account: `${prefix}-account`, mapping: `${prefix}-mapping`, post: `${prefix}-post`, target: `${prefix}-target`, op: `${prefix}-operation`, row: `${prefix}-row` };
const posted = new Date("2026-09-07T12:00:00Z"), measured = "2026-09-08T12:00:00Z", now = new Date("2026-09-08T13:00:00Z");
const hash = (v: unknown) => createHash("sha256").update(canonicalSwelloRequest(v)).digest("hex");
const observation = (): SwelloPost => ({ object:"post",id:"remote-post",platform:"instagram",account:"fixture",account_id:287,content_id:991,status:"posted",url:"https://www.instagram.com/reel/fixture/",posted_at:posted.toISOString(),stats:{views:100,likes:5,comments:2} });
const run = (patch: Partial<SwelloPost> = {}, time: string|null = measured) => importSwelloPostMetrics({operationId:ids.op,userId:ids.user,observation:{...observation(),...patch},metricsAsOf:time},{now:()=>now});
const current = () => db.platformPost.findUniqueOrThrow({where:{id:ids.row}});
async function clear() {
 await db.platformPost.deleteMany({where:{id:ids.row}});await db.swelloOperation.deleteMany({where:{scheduledPostId:ids.post}});await db.scheduledPost.deleteMany({where:{id:ids.post}});
 await db.swelloAccountMapping.deleteMany({where:{id:ids.mapping}});await db.swelloCreatorMapping.deleteMany({where:{id:ids.creator}});await db.connectedAccount.deleteMany({where:{id:ids.account}});await db.campaign.deleteMany({where:{id:ids.campaign}});await db.user.deleteMany({where:{id:ids.user}});
}
beforeEach(async()=>{
 vi.restoreAllMocks();await clear();
 await db.user.create({data:{id:ids.user,email:`${prefix}@example.invalid`,role:"CREATOR"}});
 await db.campaign.create({data:{id:ids.campaign,userId:ids.user,name:"metrics fixture",fulfilment:"BOOSTED",viewFreezeDays:14}});
 await db.connectedAccount.create({data:{id:ids.account,userId:ids.user,campaignId:ids.campaign,platform:"INSTAGRAM",platformUserId:"partner:swello:287",providerAccountId:"287",provider:"PARTNER",username:"fixture",accessToken:""}});
 await db.swelloCreatorMapping.create({data:{id:ids.creator,creatorUserId:ids.user,campaignId:ids.campaign,remoteCreatorId:280,verifiedByUserId:ids.user}});
 await db.swelloAccountMapping.create({data:{id:ids.mapping,creatorMappingId:ids.creator,connectedAccountId:ids.account,remoteAccountId:287,platform:"INSTAGRAM",schedulable:true,observedAt:posted}});
 await db.scheduledPost.create({data:{id:ids.post,userId:ids.user,campaignId:ids.campaign,description:"fixture",scheduledAt:posted,premiumRail:true,publishTransport:"SWELLO",status:"PUBLISHED"}});
 await db.postTarget.create({data:{id:ids.target,scheduledPostId:ids.post,connectedAccountId:ids.account,status:"PUBLISHED",publishedAt:posted,providerPostId:"remote-post",platformPostId:"fixture"}});
 const body={accounts:[287]},source={kind:"ripple-swello-source-v2",userId:ids.user,campaignId:ids.campaign,scheduledPostId:ids.post,video:{id:"fixture-video"},targets:[{targetId:ids.target,connectedAccountId:ids.account,accountMappingId:ids.mapping,remoteAccountId:287,platform:"INSTAGRAM"}]};
 await db.swelloOperation.create({data:{id:ids.op,scheduledPostId:ids.post,accountMappingId:ids.mapping,action:"SCHEDULE",revision:1,requestBody:body,requestHash:hash(body),clientReference:prefix,idempotencyKey:prefix,remoteAccountId:287,state:"RECEIPT_CONFIRMED",firstAttemptAt:posted,remoteContentId:991,remotePostId:"remote-post",remoteStatus:"posted",remoteUrl:observation().url,remotePostedAt:posted,remoteObservedAt:posted,authorizationSnapshot:{kind:"ripple-swello-authorized-v1",groupId:"625a5a9e-3905-4a94-9e6b-fcabcfaa3ea1",revision:1,source,sourceHash:hash(source),expectedOperationCount:1,operationIds:[ids.op],operationHashes:{[ids.op]:hash(body)},media:{issuedAt:posted.toISOString(),expiresAt:new Date(+posted+3600000).toISOString(),sourceHash:hash(source.video)},credit:{accountId:"fixture",required:0.5,charged:0.5,refunded:0}}}});
 await db.platformPost.create({data:{id:ids.row,connectedAccountId:ids.account,platformPostId:"fixture",platform:"INSTAGRAM",postedAt:posted,permalinkUrl:observation().url,scheduledPostTargetId:ids.target,viewCount:20,likeCount:1,paymentPerVideoSnapshot:"2.50"}});
});
afterAll(async()=>{await clear();await Promise.all([db.$disconnect(),appDb.$disconnect()]);});
it("runs the real candidate query, provider parser and atomic importer together",async()=>{
 swelloSwitch.enabled = true;vi.stubEnv("SWELLO_API_KEY","synthetic");
 try {
  const fetcher=vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({data:{object:"list",total:1,has_more:false,next_cursor:null,metrics_as_of:measured,posts:[observation()]}}),{status:200}));
  const result=await syncSwelloMetrics({fetch:fetcher,importMetrics:input=>importSwelloPostMetrics(input,{now:()=>now})},{maxOperations:1,maxRequests:1,maxDurationMs:10000});
  expect(result).toMatchObject({checked:1,applied:1,requests:1});expect((await current()).viewCount).toBe(100);
  expect(await db.postViewSnapshot.count({where:{platformPostId:ids.row}})).toBe(1);
  expect((await syncSwelloMetrics({fetch:fetcher,importMetrics:input=>importSwelloPostMetrics(input,{now:()=>now})},{maxOperations:1,maxRequests:1,maxDurationMs:10000})).requests).toBe(0);
 } finally {vi.unstubAllEnvs();}
});
it.each([false,true])("retains real shared429 cooldown despite concurrent version changes (longer=%s)",async longer=>{
 swelloSwitch.enabled = true;vi.stubEnv("SWELLO_API_KEY","synthetic");
 try {
  const floor=Date.now()+60000;
  const fetcher=vi.fn<typeof fetch>().mockImplementation(async()=>{
   await db.swelloOperation.update({where:{id:ids.op},data:{version:{increment:1},...(longer?{statusCheckedAt:new Date(floor+60000)}:{})}});
   return new Response("{}",{status:429,headers:{"retry-after":"60"}});
  });
  const importer=vi.fn();await syncSwelloMetrics({fetch:fetcher,importMetrics:importer},{maxOperations:1,maxRequests:1,maxDurationMs:10000});
  expect((await db.swelloOperation.findUniqueOrThrow({where:{id:ids.op}})).statusCheckedAt!.getTime()).toBeGreaterThanOrEqual(floor+(longer?60000:0));
  expect((await syncSwelloMetrics({fetch:fetcher,importMetrics:importer},{maxOperations:1,maxRequests:1,maxDurationMs:10000})).requests).toBe(0);
  expect(fetcher).toHaveBeenCalledTimes(1);expect(importer).not.toHaveBeenCalled();
 } finally {vi.unstubAllEnvs();}
});
it("atomically writes counters, provider freshness and one deterministic history point",async()=>{
 const before=await current();expect(await run()).toEqual({status:"APPLIED"});const after=await current();
 expect(after).toMatchObject({viewCount:100,likeCount:5,commentCount:2,swelloMetricsAsOf:new Date(measured),viewsSyncedAt:new Date(measured)});
 expect(after.postedAt).toEqual(before.postedAt);expect(after.paymentPerVideoSnapshot).toEqual(before.paymentPerVideoSnapshot);
 expect(await run()).toEqual({status:"STALE"});expect(await db.postViewSnapshot.count({where:{platformPostId:ids.row}})).toBe(1);
});
it("distinguishes null-view partial stats from a measured zero",async()=>{
 expect(await run({stats:{views:null,likes:9,comments:null}})).toEqual({status:"APPLIED"});expect((await current()).viewsSyncedAt).toBeNull();expect(await db.postViewSnapshot.count({where:{platformPostId:ids.row}})).toBe(0);
 expect(await run({stats:{views:0,likes:null,comments:null}},"2026-09-08T12:01:00Z")).toEqual({status:"APPLIED"});
 expect(await current()).toMatchObject({viewCount:20,likeCount:9,viewsSyncedAt:new Date("2026-09-08T12:01:00Z")});expect(await db.postViewSnapshot.count({where:{platformPostId:ids.row}})).toBe(1);
});
it.each([null,"invalid","2026-09-09T00:00:00Z","2026-09-06T00:00:00Z"])("rejects invalid/future/prepublication measurement %s",async time=>{expect((await run({},time)).status).toBe("STALE");expect((await current()).viewCount).toBe(20);});
it.each([{account_id:999},{content_id:999},{id:"foreign"},{client_reference:"foreign"},{url:"https://www.instagram.com/reel/foreign/"}])("refuses foreign binding %j",async patch=>{expect((await run(patch)).status).toBe("REFUSED");expect((await current()).swelloMetricsAsOf).toBeNull();});
it.each([{viewsFrozen:true},{excludeFromEarnings:true},{markedIrrelevantAt:posted},{manualEarningsOverride:"9.50"},{postedAt:new Date("2026-08-01T00:00:00Z")}])("preserves ineligible row %j",async patch=>{await db.platformPost.update({where:{id:ids.row},data:patch});const before=await current();expect((await run()).status).toBe("REFUSED");expect(await current()).toEqual(before);});
it("rolls back counters and watermark if history fails",async()=>{
 vi.spyOn(snapshots,"appendViewSnapshot").mockRejectedValueOnce(new Error("synthetic history failure"));const before=await current();await expect(run()).rejects.toThrow("synthetic history failure");expect(await current()).toEqual(before);
});
it("serializes concurrent duplicate observations to one receipt",async()=>{
 const results=await Promise.all([run(),run()]);expect(results.map(r=>r.status).sort()).toEqual(["APPLIED","STALE"]);expect(await db.postViewSnapshot.count({where:{platformPostId:ids.row}})).toBe(1);
});
it("does not overwrite fresher feed observations",async()=>{await db.platformPost.update({where:{id:ids.row},data:{viewsSyncedAt:new Date("2026-09-08T12:30:00Z")}});expect((await run()).status).toBe("STALE");expect((await current()).swelloMetricsAsOf).toBeNull();});
it.each(["disconnect","cancel","rebind"])("refuses current %s without counters/history",async kind=>{
 if(kind==="disconnect") await db.connectedAccount.update({where:{id:ids.account},data:{disconnectedAt:now}});
 if(kind==="cancel") await db.postTarget.update({where:{id:ids.target},data:{status:"CANCELLED"}});
 if(kind==="rebind") await db.swelloAccountMapping.update({where:{id:ids.mapping},data:{remoteAccountId:999}});
 expect((await run()).status).toBe("REFUSED");expect((await current()).viewCount).toBe(20);expect(await db.postViewSnapshot.count({where:{platformPostId:ids.row}})).toBe(0);
});
it("newer and older concurrent observations never regress the watermark",async()=>{
 await Promise.all([run({},"2026-09-08T12:30:00Z"),run()]);expect((await current()).swelloMetricsAsOf).toEqual(new Date("2026-09-08T12:30:00Z"));expect((await run()).status).toBe("STALE");
});
it("rechecks a freeze committed while waiting for the tracking-row lock",async()=>{
 let acquired!:()=>void,release!:()=>void;const locked=new Promise<void>(r=>acquired=r),hold=new Promise<void>(r=>release=r);
 const blocker=db.$transaction(async tx=>{await tx.$queryRaw`SELECT id FROM "PlatformPost" WHERE id=${ids.row} FOR UPDATE`;acquired();await hold;await tx.platformPost.update({where:{id:ids.row},data:{viewsFrozen:true}});},{timeout:10000});
 await locked;const pending=run();try{
  let waiting=false;for(let i=0;i<60;i++){const result=await db.$queryRaw<Array<{count:bigint}>>`SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%PlatformPost%'`;if(result[0].count>BigInt(0)){waiting=true;break;}await new Promise(r=>setTimeout(r,10));}expect(waiting).toBe(true);
 }finally{release();}await blocker;expect((await pending).status).toBe("REFUSED");expect((await current()).swelloMetricsAsOf).toBeNull();expect(await db.postViewSnapshot.count({where:{platformPostId:ids.row}})).toBe(0);
});
it("rejects an observation when the original counting window expires during a row-lock wait",async()=>{
 await db.campaign.update({where:{id:ids.campaign},data:{viewFreezeDays:1}});
 let clock=new Date("2026-09-09T11:59:59.999Z");
 let acquired!:()=>void,release!:()=>void;const locked=new Promise<void>(r=>acquired=r),hold=new Promise<void>(r=>release=r);
 const blocker=db.$transaction(async tx=>{await tx.$queryRaw`SELECT id FROM "PlatformPost" WHERE id=${ids.row} FOR UPDATE`;acquired();await hold;},{timeout:10000});
 await locked;
 const pending=importSwelloPostMetrics({operationId:ids.op,userId:ids.user,observation:observation(),metricsAsOf:measured},{now:()=>clock});
 try{
  let waiting=false;for(let i=0;i<60;i++){const result=await db.$queryRaw<Array<{count:bigint}>>`SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%PlatformPost%'`;if(result[0].count>BigInt(0)){waiting=true;break;}await new Promise(r=>setTimeout(r,10));}expect(waiting).toBe(true);
  clock=new Date("2026-09-09T12:00:00.000Z");
 }finally{release();}
 await blocker;expect((await pending).status).toBe("REFUSED");expect((await current()).swelloMetricsAsOf).toBeNull();expect((await current()).viewCount).toBe(20);expect(await db.postViewSnapshot.count({where:{platformPostId:ids.row}})).toBe(0);
});
