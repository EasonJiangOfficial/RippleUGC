import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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

import { prisma as db } from "@/lib/prisma";
import { dispatchSwelloSchedule } from "@/lib/swello/dispatcher";
import { claimSwelloOperation, prepareSwelloOperation } from "@/lib/swello/operation-journal";

// Only the dedicated hunt runner collects this file. No production/global fixture.
const url = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.pathname !== "/ripplev2_qa_waveoneverify") throw Error("Dispatcher proof requires exact disposable QA database");
const prefix = `qa-swello-dispatch-${randomUUID()}`;
const uid = `${prefix}-creator`, admin = `${prefix}-admin`, cid = `${prefix}-campaign`, postId = `${prefix}-post`, mapId = `${prefix}-map`, accountId = `${prefix}-account`, creatorMapId = `${prefix}-creator-map`;
const remote = 1_000_000_000 + Math.floor(Math.random() * 100_000_000);
const now = new Date("2026-09-07T17:00:00Z");
const body = () => ({ accounts: [remote], video_url: "https://media.example.invalid/final.mp4", caption: "Synthetic fixture\nKeep exact spacing.", scheduled_for: "2026-09-08T17:00:00Z" });
const prepare = (requestBody = body()) => prepareSwelloOperation({ userId: uid, scheduledPostId: postId, accountMappingId: mapId, action: "SCHEDULE", revision: 1, requestBody });
function receipt(over: Record<string, unknown> = {}) {
 return { data: { object: "schedule", content_id: 993, video: {url:body().video_url,bytes:100,source_url:null}, posts:[{id:"remote-fixture",platform:"instagram",account:"fixture",account_id:remote,status:"scheduled",scheduled_for:body().scheduled_for,requested_for:body().scheduled_for,jitter_minutes:0,post_date:"2026-09-08",...over}],warnings:[] } };
}
const fetcher = vi.fn<typeof fetch>();
const call = (id: string, clock = () => now, userId = uid) => dispatchSwelloSchedule({ operationId:id,userId }, { fetch:fetcher,now:clock });
async function clear() {
 await db.swelloOperation.deleteMany({where:{scheduledPostId:postId}});
 await db.scheduledPost.deleteMany({where:{id:postId}});
 await db.swelloAccountMapping.deleteMany({where:{id:mapId}});
 await db.swelloCreatorMapping.deleteMany({where:{id:creatorMapId}});
 await db.connectedAccount.deleteMany({where:{id:accountId}});
 await db.campaign.deleteMany({where:{id:cid}});
 await db.user.deleteMany({where:{id:{in:[uid,admin]}}});
}
beforeAll(async()=>{await db.$connect();});
beforeEach(async()=>{
 vi.stubEnv("SWELLO_API_KEY","synthetic-key");swelloSwitch.enabled = true;
 fetcher.mockReset();fetcher.mockImplementation(async()=>new Response(JSON.stringify(receipt()),{status:200}));
 await db.user.createMany({data:[{id:uid,email:`${uid}@example.invalid`,role:"CREATOR"},{id:admin,email:`${admin}@example.invalid`,role:"BRAND",adminRole:"ADMIN",plan:"ADMIN"}]});
 await db.campaign.create({data:{id:cid,userId:uid,name:"Dispatch fixture",fulfilment:"BOOSTED"}});
 await db.connectedAccount.create({data:{id:accountId,userId:uid,campaignId:cid,platform:"INSTAGRAM",platformUserId:`partner:swello:${remote}`,username:"fixture",provider:"PARTNER",accessToken:"",providerAccountId:String(remote)}});
 await db.swelloCreatorMapping.create({data:{id:creatorMapId,creatorUserId:uid,campaignId:cid,remoteCreatorId:remote-1,verifiedByUserId:admin}});
 await db.swelloAccountMapping.create({data:{id:mapId,creatorMappingId:creatorMapId,connectedAccountId:accountId,remoteAccountId:remote,platform:"INSTAGRAM",schedulable:true,observedAt:now}});
 await db.scheduledPost.create({data:{id:postId,userId:uid,campaignId:cid,description:"unchanged",scheduledAt:now}});
});
afterEach(async()=>{
 expect(await db.creditLedgerEntry.count({where:{userId:uid}})).toBe(0);
 expect(await db.platformPost.count({where:{connectedAccountId:accountId}})).toBe(0);
 expect((await db.scheduledPost.findUniqueOrThrow({where:{id:postId}})).description).toBe("unchanged");
 await clear();vi.unstubAllEnvs();vi.restoreAllMocks();
});
afterAll(async()=>{await clear();await db.$disconnect();});

describe("disabled schedule dispatcher, actual PostgreSQL and actual client with synthetic HTTP",()=>{
 it.each(["key","flag"])("missing %s does not even claim",async missing=>{
  const op=await prepare();
  // The switch and the credential are DIFFERENT questions and both must refuse.
  if(missing==="key")vi.stubEnv("SWELLO_API_KEY","");else swelloSwitch.enabled=false;
  expect(await call(op.id)).toEqual({status:"SKIPPED",reason:"DISABLED_OR_UNCONFIGURED"});
  expect((await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}})).version).toBe(0);expect(fetcher).not.toHaveBeenCalled();
 });
 it("two workers produce one POST with persisted body/key/reference outside the transaction",async()=>{
  const op=await prepare();
  fetcher.mockImplementation(async()=>{
   // If a parent transaction were held across HTTP, this independent writer would time out.
   await db.$transaction(async tx=>{await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '500ms'");await tx.$queryRaw`SELECT id FROM "User" WHERE id=${uid} FOR UPDATE`;});
   return new Response(JSON.stringify(receipt()),{status:200});
  });
  const results=await Promise.all([call(op.id),call(op.id)]);
  expect(results.filter(x=>x.status==="RECEIPT_PENDING")).toHaveLength(1);expect(fetcher).toHaveBeenCalledTimes(1);
  const [endpoint,init]=fetcher.mock.calls[0];expect(String(endpoint)).toBe("https://api.swello.ai/v1/schedule");
  expect(JSON.parse(String(init?.body))).toEqual({...body(),client_reference:op.clientReference});
  expect(new Headers(init?.headers).get("Idempotency-Key")).toBe(op.idempotencyKey);
  const saved=await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}});
  expect(saved.state).toBe("RECEIPT_PENDING");expect(saved.requestBody).toEqual(op.requestBody);expect(saved.requestHash).toBe(op.requestHash);
  await call(op.id);expect(fetcher).toHaveBeenCalledTimes(1);
 });
 it.each([400,409,423,429,500])("HTTP%s remains UNKNOWN, with no automatic retry",async status=>{
  const op=await prepare();fetcher.mockImplementation(async()=>new Response(JSON.stringify({error:"synthetic"}),{status}));
  expect(await call(op.id)).toEqual({status:"UNKNOWN"});await call(op.id);expect(fetcher).toHaveBeenCalledTimes(1);
  expect((await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}})).state).toBe("UNKNOWN");
 });
 it.each([{account_id:remote+1},{platform:"tiktok"},{requested_for:"2026-09-08T18:00:00Z"},{status:"failed"}])("does not accept mismatched receipt %j",async over=>{
  const op=await prepare();fetcher.mockImplementation(async()=>new Response(JSON.stringify(receipt(over)),{status:200}));
  expect(await call(op.id)).toEqual({status:"UNKNOWN"});expect((await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}})).remotePostId).toBeNull();
 });
 it("crash after lease but before HTTP never gets a fresh attempt",async()=>{
  const op=await prepare();await claimSwelloOperation(op.id,uid,now);
  await call(op.id,()=>new Date(+now+31_000));expect(fetcher).not.toHaveBeenCalled();
  expect((await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}})).state).toBe("UNKNOWN");
 });
 it("provider accepted then local receipt commit failed; expiry never posts again",async()=>{
  const op=await prepare();
  const trigger=`qa_swello_dispatch_${randomUUID().replaceAll("-","")}`;
  // Unique trigger, exact synthetic operation only; rollback is PostgreSQL's.
  // IDs below are database-generated cuid / locally generated hex, never input.
  await db.$executeRawUnsafe(`CREATE FUNCTION ${trigger}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.id = '${op.id}' AND NEW.state = 'RECEIPT_PENDING' THEN RAISE EXCEPTION 'synthetic receipt storage failure'; END IF; RETURN NEW; END $$`);
  try {
   await db.$executeRawUnsafe(`CREATE TRIGGER ${trigger} BEFORE UPDATE ON "SwelloOperation" FOR EACH ROW EXECUTE FUNCTION ${trigger}()`);
   await expect(call(op.id)).rejects.toThrow("synthetic receipt storage failure");
  } finally {
   await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${trigger} ON "SwelloOperation"`);
   await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${trigger}()`);
  }
  expect((await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}})).state).toBe("ATTEMPTING");
  await call(op.id,()=>new Date(+now+31_000));expect(fetcher).toHaveBeenCalledTimes(1);
  expect((await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}})).state).toBe("UNKNOWN");
 });
 it("lost success response remains unknown with immutable identity",async()=>{
  const op=await prepare();fetcher.mockRejectedValue(new Error("synthetic lost response after acceptance"));
  expect(await call(op.id)).toEqual({status:"UNKNOWN"});await call(op.id,()=>new Date(+now+31_000));
  const saved=await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}});expect(fetcher).toHaveBeenCalledTimes(1);expect(saved.idempotencyKey).toBe(op.idempotencyKey);expect(saved.clientReference).toBe(op.clientReference);expect(saved.requestBody).toEqual(op.requestBody);
 });
 it.each(["foreign","rebind","revoked"])("fresh %s scope cannot dispatch",async change=>{
  const op=await prepare();if(change==="rebind")await db.connectedAccount.update({where:{id:accountId},data:{campaignId:null}});
  if(change==="revoked")await db.swelloCreatorMapping.update({where:{id:creatorMapId},data:{revokedAt:now}});
  expect(await call(op.id,()=>now,change==="foreign"?admin:uid)).toEqual({status:"SKIPPED",reason:"SCOPE_CHANGED"});expect(fetcher).not.toHaveBeenCalled();
  expect((await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}})).firstAttemptAt).toBeNull();
 });
 it("requires at least two hours before any claim",async()=>{
  const op=await prepare({...body(),scheduled_for:new Date(+now+7_199_999).toISOString()});
  expect(await call(op.id)).toEqual({status:"SKIPPED",reason:"LEAD_TIME"});expect(fetcher).not.toHaveBeenCalled();
  expect((await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}})).firstAttemptAt).toBeNull();
 });
 it.each(["version","hash","action"])("locked expected %s mismatch refuses claim",async change=>{
  const op=await prepare();
  const expected={version:op.version,requestHash:op.requestHash,action:"SCHEDULE" as const};
  if(change==="version")await db.swelloOperation.update({where:{id:op.id},data:{version:{increment:1}}});
  if(change==="hash")expected.requestHash="stale";
  if(change==="action")await db.swelloOperation.update({where:{id:op.id},data:{action:"PATCH"}});
  expect(await claimSwelloOperation(op.id,uid,now,expected)).toBeNull();expect(fetcher).not.toHaveBeenCalled();
 });
});
