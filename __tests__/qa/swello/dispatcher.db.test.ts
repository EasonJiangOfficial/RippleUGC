vi.mock("@/lib/storage", async original => ({
 ...(await original<typeof import("@/lib/storage")>()),
 createSignedDownloadUrl: async (path: string) => `https://media.example.invalid/${encodeURIComponent(path)}?sig=synthetic`,
}));

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma as db } from "@/lib/prisma";
import { dispatchSwelloSchedule } from "@/lib/swello/dispatcher";
import { authorizeSwelloSchedule } from "@/lib/swello/authorization";
import { claimAuthorizedSwelloSchedule } from "@/lib/swello/authorized-claim";
import { claimSwelloOperation } from "@/lib/swello/operation-journal";
import { BOOSTED_PIPELINE_MIN_LEAD_MS } from "@/lib/scheduling/lead-time";
import { LAST_KNOWN_BOOSTED_LIMITS } from "@/lib/scheduling/boosted-window";
import { boostedSlot, cleanupWorld, H, seedWorld, SwelloSim, type World } from "./helpers/boosted-lifecycle";

// Only the dedicated hunt runner collects this file. No production/global fixture.
//   scripts/qa/infra/createdb-lane.sh waveoneverify
//   QA_LANE=waveoneverify scripts/qa/infra/qa.sh node node_modules/prisma/build/index.js migrate deploy
//   QA_LANE=waveoneverify scripts/qa/infra/qa.sh vitest -c vitest.qa.config.ts __tests__/qa/swello/dispatcher.db.test.ts
// Every operation comes from the producer (authorizeSwelloSchedule): a paying
// creator's single-target Boosted post, charged and stamped. A bare journal
// intent has no authorization and can never dispatch.
const url = new URL(process.env.DATABASE_URL ?? "http://invalid");
if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.pathname !== "/ripplev2_qa_waveoneverify") throw Error("Dispatcher proof requires exact disposable QA database");
const caption = "Synthetic fixture\nKeep exact spacing.";
let world: World, uid: string, admin: string, postId: string, accountId: string, creatorMapId: string, remote: number, slot: Date, ledger: string[];
function receipt(over: Record<string, unknown> = {}) {
 const at = slot.toISOString();
 return { data: { object: "schedule", content_id: 993, video: {url:"https://media.example.invalid/final.mp4",bytes:100,source_url:null}, posts:[{id:"remote-fixture",platform:"instagram",account:"fixture",account_id:remote,status:"scheduled",scheduled_for:at,requested_for:at,jitter_minutes:0,post_date:at.slice(0,10),...over}],warnings:[] } };
}
const fetcher = vi.fn<typeof fetch>();
// Anything but the injected client (e.g. a live capabilities read) is a leak.
const offline = vi.fn<typeof fetch>(async () => { throw Error("unexpected network call"); });
const later = () => new Date(Date.now() + 31_000);
const call = (id: string, clock = () => new Date(), userId = uid) => dispatchSwelloSchedule({ operationId:id,userId }, { fetch:fetcher,now:clock,limits:async()=>LAST_KNOWN_BOOSTED_LIMITS });
const ledgerIds = async () => (await db.creditLedgerEntry.findMany({where:{userId:uid},select:{id:true}})).map(row=>row.id).sort();
/** The producer charges and stamps the group; dispatch must never move credits after it. */
async function authorize() {
 const { operationIds } = await authorizeSwelloSchedule({ userId:uid, scheduledPostId:postId, revision:1, transport:"SWELLO" });
 expect(operationIds).toHaveLength(1);
 ledger = await ledgerIds();
 return db.swelloOperation.findUniqueOrThrow({ where:{id:operationIds[0]} });
}
beforeEach(async()=>{
 vi.stubEnv("SWELLO_API_KEY","synthetic-key");vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED","true");vi.stubGlobal("fetch",offline);
 fetcher.mockReset();fetcher.mockImplementation(async()=>new Response(JSON.stringify(receipt()),{status:200}));offline.mockClear();
 // A paying (MAX) creator on a BOOSTED deal with Swello-mapped partner accounts and cycle credits.
 world = await seedWorld(new SwelloSim());
 ({ uid, admin } = world); accountId = world.accounts.INSTAGRAM.id; remote = world.accounts.INSTAGRAM.remote;
 creatorMapId = (await db.swelloCreatorMapping.findFirstOrThrow({where:{creatorUserId:uid}})).id;
 slot = boostedSlot(26 * H); postId = `${world.prefix}-post-${randomUUID().slice(0,8)}`;
 await db.video.create({data:{id:`${postId}-video`,userId:uid,filename:"final.mp4",storagePath:`${world.prefix}/final.mp4`,sizeBytes:BigInt(100),mimeType:"video/mp4"}});
 await db.scheduledPost.create({data:{id:postId,userId:uid,campaignId:world.cid,videoId:`${postId}-video`,description:caption,scheduledAt:slot,status:"SCHEDULED",publishTransport:"SWELLO_PENDING",premiumRail:true,creatorRequireApproval:false}});
 await db.postTarget.create({data:{scheduledPostId:postId,connectedAccountId:accountId,status:"SCHEDULED"}});
 ledger = await ledgerIds();
});
afterEach(async()=>{
 expect(await ledgerIds()).toEqual(ledger);
 expect(offline).not.toHaveBeenCalled();
 expect(await db.platformPost.count({where:{connectedAccountId:accountId}})).toBe(0);
 expect((await db.scheduledPost.findUniqueOrThrow({where:{id:postId}})).description).toBe(caption);
 await cleanupWorld(world);vi.unstubAllEnvs();vi.unstubAllGlobals();vi.restoreAllMocks();
});
afterAll(async()=>{await db.$disconnect();});

describe("disabled schedule dispatcher, actual PostgreSQL and actual client with synthetic HTTP",()=>{
 it.each(["key","flag"])("missing %s does not even claim",async missing=>{
  const op=await authorize();vi.stubEnv(missing==="key"?"SWELLO_API_KEY":"SWELLO_SCHEDULE_DISPATCH_ENABLED","");
  expect(await call(op.id)).toEqual({status:"SKIPPED",reason:"DISABLED_OR_UNCONFIGURED"});
  expect((await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}})).version).toBe(op.version);expect(fetcher).not.toHaveBeenCalled();
 });
 it("two workers produce one POST with persisted body/key/reference outside the transaction",async()=>{
  const op=await authorize();
  expect(op.requestBody).toMatchObject({accounts:[remote],caption,scheduled_for:slot.toISOString(),video_url:expect.stringMatching(/^https:\/\/media\.example\.invalid\//)});
  fetcher.mockImplementation(async()=>{
   // If a parent transaction were held across HTTP, this independent writer would time out.
   await db.$transaction(async tx=>{await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '500ms'");await tx.$queryRaw`SELECT id FROM "User" WHERE id=${uid} FOR UPDATE`;});
   return new Response(JSON.stringify(receipt()),{status:200});
  });
  const results=await Promise.all([call(op.id),call(op.id)]);
  expect(results.filter(x=>x.status==="RECEIPT_PENDING")).toHaveLength(1);expect(fetcher).toHaveBeenCalledTimes(1);
  const [endpoint,init]=fetcher.mock.calls[0];expect(String(endpoint)).toBe("https://api.swello.ai/v1/schedule");
  expect(JSON.parse(String(init?.body))).toEqual({...(op.requestBody as Record<string, unknown>),client_reference:op.clientReference});
  expect(new Headers(init?.headers).get("Idempotency-Key")).toBe(op.idempotencyKey);
  const saved=await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}});
  // B4: the validated POST receipt confirms at once, from its own remote IDs.
  expect(saved.state).toBe("RECEIPT_CONFIRMED");expect(saved.remoteContentId).toBe(993);expect(saved.remotePostId).toBe("remote-fixture");expect(saved.requestBody).toEqual(op.requestBody);expect(saved.requestHash).toBe(op.requestHash);
  await call(op.id);expect(fetcher).toHaveBeenCalledTimes(1);
 });
 it.each([400,409,423,429,500])("HTTP%s remains UNKNOWN, with no automatic retry",async status=>{
  const op=await authorize();fetcher.mockImplementation(async()=>new Response(JSON.stringify({error:"synthetic"}),{status}));
  expect(await call(op.id)).toEqual({status:"UNKNOWN"});await call(op.id);expect(fetcher).toHaveBeenCalledTimes(1);
  expect((await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}})).state).toBe("UNKNOWN");
 });
 it.each([
  ["another account",()=>({account_id:remote+1})],
  ["another platform",()=>({platform:"tiktok"})],
  ["another requested time",()=>({requested_for:new Date(+slot+H).toISOString()})],
  ["a failed status",()=>({status:"failed"})],
 ])("does not accept a receipt with %s",async(_,over)=>{
  const op=await authorize();fetcher.mockImplementation(async()=>new Response(JSON.stringify(receipt(over())),{status:200}));
  expect(await call(op.id)).toEqual({status:"UNKNOWN"});expect(fetcher).toHaveBeenCalledTimes(1);expect((await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}})).remotePostId).toBeNull();
 });
 it("crash after lease but before HTTP never gets a fresh attempt",async()=>{
  const op=await authorize();expect((await claimAuthorizedSwelloSchedule(op.id,uid))?.state).toBe("ATTEMPTING");
  await call(op.id,later);expect(fetcher).not.toHaveBeenCalled();
  expect((await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}})).state).toBe("UNKNOWN");
 });
 it("provider accepted then local receipt commit failed; expiry never posts again",async()=>{
  const op=await authorize();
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
  await call(op.id,later);expect(fetcher).toHaveBeenCalledTimes(1);
  expect((await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}})).state).toBe("UNKNOWN");
 });
 it("lost success response remains unknown with immutable identity",async()=>{
  const op=await authorize();fetcher.mockRejectedValue(new Error("synthetic lost response after acceptance"));
  expect(await call(op.id)).toEqual({status:"UNKNOWN"});await call(op.id,later);
  const saved=await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}});expect(fetcher).toHaveBeenCalledTimes(1);expect(saved.idempotencyKey).toBe(op.idempotencyKey);expect(saved.clientReference).toBe(op.clientReference);expect(saved.requestBody).toEqual(op.requestBody);
 });
 it.each(["foreign","rebind","revoked"])("fresh %s scope cannot dispatch",async change=>{
  const op=await authorize();if(change==="rebind")await db.connectedAccount.update({where:{id:accountId},data:{campaignId:null}});
  if(change==="revoked")await db.swelloCreatorMapping.update({where:{id:creatorMapId},data:{revokedAt:new Date()}});
  // The authorized claim rebuilds the source under locks; a changed scope no longer matches the stamp.
  expect(await call(op.id,undefined,change==="foreign"?admin:uid)).toEqual({status:"SKIPPED",reason:"NOT_AUTHORIZED",detail:"SOURCE_CHANGED"});expect(fetcher).not.toHaveBeenCalled();
  const saved=await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}});expect(saved.firstAttemptAt).toBeNull();expect(saved.state).toBe("INTENT");
 });
 it("under the pipeline lead nothing is claimed or sent: the intent is refused, never looped (B9)",async()=>{
  const op=await authorize();
  expect(await call(op.id,()=>new Date(+slot-BOOSTED_PIPELINE_MIN_LEAD_MS+1))).toMatchObject({status:"REFUSED",reason:"LEAD_TIME"});expect(fetcher).not.toHaveBeenCalled();
  const saved=await db.swelloOperation.findUniqueOrThrow({where:{id:op.id}});expect(saved.firstAttemptAt).toBeNull();expect(saved.state).toBe("REFUSED");
  // The never-sent group's charge comes back in full, and only that.
  const rows=await db.creditLedgerEntry.findMany({where:{userId:uid,refType:"SCHEDULED_POST",refId:postId}});
  const sum=(type:string)=>rows.filter(r=>r.type===type).reduce((total,r)=>total+Math.abs(r.amountCredits.toNumber()),0);
  expect(sum("DEBIT")).toBeGreaterThan(0);expect(sum("REFUND")).toBeCloseTo(sum("DEBIT"),6);
  expect((await ledgerIds()).filter(id=>!ledger.includes(id))).toEqual(rows.filter(r=>r.type==="REFUND").map(r=>r.id).sort());
  ledger=await ledgerIds();
 });
 it.each(["version","hash","action"])("locked expected %s mismatch refuses claim",async change=>{
  const op=await authorize();
  const expected={version:op.version,requestHash:op.requestHash,action:"SCHEDULE" as const};
  if(change==="version")await db.swelloOperation.update({where:{id:op.id},data:{version:{increment:1}}});
  if(change==="hash")expected.requestHash="stale";
  if(change==="action")await db.swelloOperation.update({where:{id:op.id},data:{action:"PATCH"}});
  expect(await claimSwelloOperation(op.id,uid,new Date(),expected)).toBeNull();expect(fetcher).not.toHaveBeenCalled();
 });
});
