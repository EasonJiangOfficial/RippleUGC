import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { prisma as db } from "@/lib/prisma";
import { ALERT_CODES, ALERT_SOURCES } from "@/lib/alerts/registry";
const state=vi.hoisted(()=>({runAt:new Date(Date.now()-10_000).toISOString()}));
vi.mock("@/lib/worker-heartbeat",()=>({STALE_THRESHOLDS:{},RETIRED_HEARTBEAT_SERVICES:new Set<string>(),readAllHeartbeats:async()=>({services:{"auto-refresh-views":{service:"auto-refresh-views",status:"ok",message:"76 users, 7613 posts synced, 0 errors",lastRunAt:state.runAt,stale:false}},workerStartedAt:null})}));
vi.mock("@/lib/site-settings",()=>({getSiteSettings:async()=>({autoRefreshEnabled:true,inspirationAutoRefresh:true})}));
vi.mock("@/lib/alerts/record",()=>({recordAlert:vi.fn(),resolveAlert:vi.fn().mockResolvedValue(0)}));
import { checkHeartbeatStaleness } from "@/lib/alerts/heartbeat-staleness";
const url=new URL(process.env.DATABASE_URL??"http://invalid");
if(!['localhost','127.0.0.1'].includes(url.hostname)||url.pathname!=="/ripplev2_qa_waveoneverify")throw Error("Wrong QA DB");
const prefix=`qa-partial-review-${randomUUID()}`;const ids:string[]=[];
const scope={source:ALERT_SOURCES.INTERNAL_ALERTS,code:ALERT_CODES.WORKER_UNHANDLED_ERROR,entityType:"ServiceHeartbeat",entityId:"auto-refresh-views",resolvedAt:null};
async function add(over:Record<string,unknown>={}){
 const id=`${prefix}-${ids.length}`;ids.push(id);
 return db.systemAlert.create({data:{id,severity:"ERROR",message:"synthetic fixture",fingerprint:id,...scope,lastSeenAt:new Date(+new Date(state.runAt)-1_000),context:{heartbeatFailure:"auto-refresh-views"},...over}});
}
beforeAll(async()=>{if(await db.systemAlert.count({where:scope}))throw Error("Existing incidents could be touched; refusing proof");});
afterAll(async()=>{await db.systemAlert.deleteMany({where:{id:{in:ids}}});await db.$disconnect();});
it("real UPDATE closes only older marked heartbeat incident and preserves unrelated/newer/closed rows",async()=>{
 const old=await add();
 const others=await Promise.all([
  add({context:{kind:"unhandledRejection"}}),add({lastSeenAt:new Date(state.runAt)}),add({lastSeenAt:new Date(+new Date(state.runAt)+1000)}),
  add({source:"synthetic-other-source"}),add({entityId:"another-worker"}),add({entityType:"Process"}),add({resolvedAt:new Date(+new Date(state.runAt)-500),resolvedBy:"already-resolved"})
 ]);
 await checkHeartbeatStaleness();
 expect((await db.systemAlert.findUniqueOrThrow({where:{id:old.id}})).resolvedBy).toBe("auto/auto-refresh-clean-completion");
 for(const row of others){const saved=await db.systemAlert.findUniqueOrThrow({where:{id:row.id}});expect(saved.resolvedAt).toEqual(row.resolvedAt);expect(saved.resolvedBy).toBe(row.resolvedBy);}
});
it.each(["timestamp","context"])("concurrent %s change while recovery waits on a row lock survives",async change=>{
 const row=await add();let release!:()=>void,entered!:()=>void;
 const hold=new Promise<void>(r=>release=r),ready=new Promise<void>(r=>entered=r);
 const writer=db.$transaction(async tx=>{
  await tx.$queryRaw`SELECT id FROM "SystemAlert" WHERE id=${row.id} FOR UPDATE`;
  await tx.systemAlert.update({where:{id:row.id},data:change==="timestamp"?{lastSeenAt:new Date(+new Date(state.runAt)+2000)}:{context:{kind:"unhandledRejection"}}});
  entered();await hold;
 });
 await ready;
 let updateEntered!:()=>void;const updating=new Promise<void>(r=>updateEntered=r);
 const original=db.systemAlert.updateMany.bind(db.systemAlert);
 const spy=vi.spyOn(db.systemAlert,"updateMany").mockImplementation((args)=>{updateEntered();return original(args);});
 const recovery=checkHeartbeatStaleness();await updating;
 release();await writer;await recovery;spy.mockRestore();
 expect((await db.systemAlert.findUniqueOrThrow({where:{id:row.id}})).resolvedAt).toBeNull();
});
