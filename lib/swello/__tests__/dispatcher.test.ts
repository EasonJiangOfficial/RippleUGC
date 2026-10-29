import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({find:vi.fn(),claim:vi.fn(),record:vi.fn(),confirm:vi.fn(),postLog:vi.fn(),refuse:vi.fn(),notify:vi.fn(),current:vi.fn(),group:vi.fn(),tx:{} as Record<string,unknown>}));
vi.mock("../unknown-schedule-reconciliation",async original=>({...await original<typeof import("../unknown-schedule-reconciliation")>(),refuseSwelloScheduleInTx:mocks.refuse}));
vi.mock("@/lib/notification-service",()=>({createNotification:mocks.notify}));
// The refusal notice reads committed facts after the (mocked) settlement: this
// operation REFUSED with the code the settlement was given, no credits back.
vi.mock("@/lib/prisma",()=>({prisma:{swelloOperation:{findUnique:mocks.find,findMany:async()=>[{id:"operation",action:"SCHEDULE",revision:1,state:"REFUSED",refusalCode:mocks.refuse.mock.calls.at(-1)?.[2]?.refusalCode??null,remoteContentId:null,remotePostId:null,accountMappingId:"mapping",requestBody:{}}]},creditLedgerEntry:{findMany:async()=>[]},notification:{updateMany:async()=>({count:0})},postLog:{create:mocks.postLog},$transaction:async(fn:(tx:unknown)=>unknown)=>fn(mocks.tx)}}));
vi.mock("../operation-journal",async original=>{
 const actual=await original<typeof import("../operation-journal")>();
 return {...actual,recordSwelloAttempt:mocks.record,confirmSwelloScheduleReceipt:mocks.confirm};
});
vi.mock("../authorized-claim",async original=>{
 const actual=await original<typeof import("../authorized-claim")>();
 return {...actual,claimAuthorizedSwelloSchedule:mocks.claim};
});
import { dispatchSwelloSchedule } from "../dispatcher";
import { canonicalSwelloRequest } from "../operation-journal";
import { SwelloAuthorizedClaimRefusal } from "../authorized-claim";
import { LAST_KNOWN_BOOSTED_LIMITS } from "@/lib/scheduling/boosted-window";
const now=new Date("2026-09-07T17:00:00Z");
const body={accounts:[287],video_url:"https://media.example.invalid/final.mp4",caption:"  exact\ncaption  ",scheduled_for:"2026-09-08T17:00:00Z"};
const hash=(value:unknown)=>createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
// A legacy half-credit stamp still needs its exact target allocation source.
// The stamp names the video's storage path: every send signs it afresh.
const source={kind:"ripple-swello-source-v2",video:{id:"synthetic-video",storagePath:"videos/creator/final.mp4"},targets:[{targetId:"target",connectedAccountId:"account",accountMappingId:"mapping",remoteAccountId:287,platform:"INSTAGRAM"}]};
const authorization=(requestBody:Record<string,unknown>)=>({kind:"ripple-swello-authorized-v1",groupId:"625a5a9e-3905-4a94-9e6b-fcabcfaa3ea1",revision:1,source,sourceHash:hash(source),expectedOperationCount:1,operationIds:["operation"],operationHashes:{operation:hash(requestBody)},media:{issuedAt:now.toISOString(),expiresAt:new Date(+now+3_600_000).toISOString(),sourceHash:hash(source.video)},credit:{accountId:"credit",required:0.5,charged:0.5,refunded:0}});
const make=(requestBody: Record<string,unknown> = body)=>({id:"operation",action:"SCHEDULE",state:"INTENT",version:0,scheduledPostId:"post",requestBody,authorizationSnapshot:authorization(requestBody),requestHash:createHash("sha256").update(canonicalSwelloRequest(requestBody)).digest("hex"),remoteAccountId:287,clientReference:"reference",idempotencyKey:"immutable-key",accountMapping:{platform:"INSTAGRAM"}});
const fetcher=vi.fn<typeof fetch>();
const FRESH="https://media.example.invalid/final.mp4?X-Amz-Credential=fresh&X-Amz-Signature=fresh";
const sign=vi.fn(async(_path:string,_seconds:number)=>FRESH);
const run=(clock=()=>now)=>dispatchSwelloSchedule({operationId:"operation",userId:"creator"},{fetch:fetcher,now:clock,limits:async()=>LAST_KNOWN_BOOSTED_LIMITS,signMedia:sign});
const response=(over={})=>new Response(JSON.stringify({data:{object:"schedule",content_id:993,video:{url:body.video_url,bytes:100,source_url:null},posts:[{id:"remote",platform:"instagram",account:"fixture",account_id:287,status:"queued",scheduled_for:body.scheduled_for,requested_for:body.scheduled_for,jitter_minutes:0,post_date:"2026-09-08"}],warnings:[],...over}}),{status:200});
beforeEach(()=>{
 vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED","true");vi.stubEnv("SWELLO_API_KEY","synthetic-key");
 mocks.find.mockReset().mockResolvedValue(make());mocks.claim.mockReset().mockImplementation(async()=>({...make(),version:1,attemptToken:"lease-token"}));mocks.record.mockReset().mockResolvedValue({});mocks.confirm.mockReset().mockResolvedValue({state:"RECEIPT_CONFIRMED"});mocks.postLog.mockReset().mockResolvedValue({});mocks.refuse.mockReset().mockResolvedValue({userId:"creator",refundedCredits:0});mocks.notify.mockReset().mockResolvedValue({ok:true});
 mocks.current.mockReset().mockResolvedValue({id:"operation",state:"ATTEMPTING",attemptToken:"lease-token",remoteContentId:null,remotePostId:null,scheduledPostId:"post"});
 mocks.group.mockReset().mockResolvedValue([]);
 mocks.tx={$queryRaw:vi.fn(),swelloOperation:{findUnique:mocks.current,findMany:mocks.group}};
 fetcher.mockReset().mockImplementation(async()=>response());
 sign.mockReset().mockImplementation(async()=>FRESH);
});
afterEach(()=>vi.unstubAllEnvs());
describe("schedule dispatcher fail-closed boundaries",()=>{
 it.each(["missing targets", "repriced legacy"])("never sends a malformed %s authorization even after a mocked claim",async variant=>{
  const operation=structuredClone(make());
  if(variant==="missing targets") {
   Reflect.deleteProperty(operation.authorizationSnapshot.source,"targets");
   operation.authorizationSnapshot.sourceHash=hash(operation.authorizationSnapshot.source);
  } else operation.authorizationSnapshot.credit.required=operation.authorizationSnapshot.credit.charged=1;
  mocks.claim.mockResolvedValue({...operation,version:1,attemptToken:"lease-token"});
  expect(await run()).toEqual({status:"UNKNOWN"});
  expect(fetcher).not.toHaveBeenCalled();
 });
 it.each([false,true])("dispatches authorized Instagram facebook_crosspost=%s unchanged",async facebook_crosspost=>{
  const operation=make({...body,facebook_crosspost});
  mocks.find.mockResolvedValue(operation);mocks.claim.mockResolvedValue({...operation,version:1,attemptToken:"lease-token"});
  expect(await run()).toEqual({status:"RECEIPT_PENDING"});
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({accounts:[287],facebook_crosspost});
 });
 it("dispatches an authorized Instagram trial reel with trial_reel unchanged",async()=>{
  const operation=make({...body,trial_reel:true});
  mocks.find.mockResolvedValue(operation);mocks.claim.mockResolvedValue({...operation,version:1,attemptToken:"lease-token"});
  expect(await run()).toEqual({status:"RECEIPT_PENDING"});
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({accounts:[287],trial_reel:true});
 });
 it.each(["YOUTUBE","TIKTOK","SNAPCHAT"])("refuses a trial_reel body bound to a %s identity",async platform=>{
  mocks.find.mockResolvedValue({...make({...body,trial_reel:true}),accountMapping:{platform}});
  expect(await run()).toEqual({status:"SKIPPED",reason:"INVALID_BINDING"});
  expect(mocks.claim).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
 });
 it.each([false,true])("refuses facebook_crosspost=%s on a non-Instagram identity",async facebook_crosspost=>{
  mocks.find.mockResolvedValue({...make({...body,facebook_crosspost}),accountMapping:{platform:"YOUTUBE"}});
  expect(await run()).toEqual({status:"SKIPPED",reason:"INVALID_BINDING"});
  expect(mocks.claim).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
 });
 it.each(["posts_too_close", "outside_posting_window", "drive_url", "facebook_not_linked", "duplicate_video"])("records documented %s warning without raw content or resend",async code=>{
  fetcher.mockResolvedValue(new Response(JSON.stringify({error:{code:"needs_confirmation",message:"private"},warnings:[{code,message:"secret"}]}),{status:409}));
  mocks.record.mockResolvedValue({state:"CONFIRMATION_REQUIRED"});
  expect(await run()).toEqual({status:"CONFIRMATION_REQUIRED"});
  expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({outcome:"CONFIRMATION_REQUIRED",warningCodes:[code],expectedRequestHash:make().requestHash,expectedVersion:1}),now);
  expect(JSON.stringify(mocks.record.mock.calls)).not.toMatch(/private|secret/);
  mocks.claim.mockResolvedValue(null);await run();expect(fetcher).toHaveBeenCalledTimes(1);
 });
 it("reports retained receipt evidence instead of a late no-write warning",async()=>{
  fetcher.mockResolvedValue(new Response(JSON.stringify({error:{code:"needs_confirmation"},warnings:[{code:"duplicate_video"}]}),{status:409}));
  mocks.record.mockResolvedValue({state:"RECEIPT_CONFIRMED"});
  expect(await run()).toEqual({status:"RECEIPT_PENDING"});
 });
 it.each([
  {error:{code:"conflict"},warnings:[{code:"duplicate_video"}]},
  {error:{code:"needs_confirmation"},warnings:[]},
  {error:{code:"needs_confirmation"},warnings:[{code:"unknown"}]},
  {error:{code:"needs_confirmation",warnings:[{code:"duplicate_video"}]}},
  {error:{code:"needs_confirmation"},warnings:[{code:"duplicate_video"}],client_reference:"foreign"},
  {error:{code:"needs_confirmation"},warnings:[{code:"duplicate_video"}],data:{content_id:99}},
  {error:{code:"needs_confirmation"},warnings:[{code:"duplicate_video",account_id:999}]},
 ])("keeps unsupported or foreign warning envelope UNKNOWN: %j",async envelope=>{
  fetcher.mockResolvedValue(new Response(JSON.stringify(envelope),{status:409}));
  expect(await run()).toEqual({status:"UNKNOWN"});
 });
 it("logs the uncertain envelope's structure only, never provider text",async()=>{
  const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
  try{
   fetcher.mockResolvedValue(new Response(JSON.stringify({error:{code:"needs_confirmation",message:"secret text"},warnings:[{code:"posts_too_close",message:"secret too",account_id:718}]}),{status:409}));
   expect(await run()).toEqual({status:"UNKNOWN"});
   const line=warn.mock.calls.map(c=>String(c[0])).find(l=>l.startsWith("[swello-dispatch]"))!;
   expect(line).toContain("status=409");expect(line).toContain("code=needs_confirmation");
   expect(line).toContain("warnings=posts_too_close");expect(line).toContain("warningKeys=account_id,code,message");
   expect(line).not.toContain("secret");
  }finally{warn.mockRestore();}
 });
 it.each([undefined,"false","1","TRUE"])("flag %s returns before any database read",async flag=>{
  vi.stubEnv("SWELLO_SCHEDULE_DISPATCH_ENABLED",flag);expect(await run()).toEqual({status:"SKIPPED",reason:"DISABLED_OR_UNCONFIGURED"});expect(mocks.find).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
 });
 it("blank key returns before DB read",async()=>{vi.stubEnv("SWELLO_API_KEY","  ");await run();expect(mocks.find).not.toHaveBeenCalled();});
 it.each([
  {accounts:[287,288]}, {accounts:[288]}, {client_reference:"different"}, {force:true},
 ])("rejects unbound or unsupported request before claim %j",async patch=>{
  mocks.find.mockResolvedValue(make({...body,...patch}));expect(await run()).toEqual({status:"SKIPPED",reason:"INVALID_BINDING"});expect(mocks.claim).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
 });
 it("rejects body corruption before claiming",async()=>{mocks.find.mockResolvedValue({...make(),requestHash:"wrong"});expect((await run()).status).toBe("SKIPPED");expect(mocks.claim).not.toHaveBeenCalled();});
 it("does not claim PATCH operations",async()=>{mocks.find.mockResolvedValue({...make(),action:"PATCH"});expect(await run()).toEqual({status:"SKIPPED",reason:"UNSUPPORTED_INTENT"});expect(mocks.claim).not.toHaveBeenCalled();});
 it.each([new Date(+now+120*86_400_000+1).toISOString(),"bad"])("rejects lead outside known bounds %s",async scheduled_for=>{
  mocks.find.mockResolvedValue(make({...body,scheduled_for}));expect(await run()).toEqual({status:"SKIPPED",reason:"LEAD_TIME"});expect(mocks.claim).not.toHaveBeenCalled();expect(mocks.refuse).not.toHaveBeenCalled();
 });
 it("B9: an intent whose slot is under the lead is settled once, never looped: REFUSED, creator told, no claim or POST",async()=>{
  mocks.find.mockResolvedValue(make({...body,scheduled_for:new Date(+now+3_600_000).toISOString()}));
  mocks.current.mockResolvedValue({id:"operation",state:"INTENT",version:0,firstAttemptAt:null,attemptToken:null,leaseExpiresAt:null,remoteContentId:null,remotePostId:null,scheduledPostId:"post"});
  expect(await run()).toMatchObject({status:"REFUSED",reason:"LEAD_TIME"});
  expect(mocks.refuse).toHaveBeenCalledWith(mocks.tx,expect.objectContaining({id:"operation"}),expect.objectContaining({refusalCode:"LEAD_TIME"}));
  expect(mocks.notify).toHaveBeenCalledTimes(1);expect(mocks.notify.mock.calls[0][0]).toMatchObject({type:"POST_FAILED",dedupeKey:"swello-refused:post:r1"});
  expect(mocks.claim).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
  // A second tick finds it no longer INTENT: nothing is settled or sent again.
  mocks.refuse.mockClear();mocks.notify.mockClear();
  mocks.current.mockResolvedValue({id:"operation",state:"REFUSED",version:1,remoteContentId:null,remotePostId:null,scheduledPostId:"post"});
  expect(await run()).toEqual({status:"SKIPPED",reason:"LEAD_TIME"});expect(mocks.refuse).not.toHaveBeenCalled();expect(mocks.notify).not.toHaveBeenCalled();
 });
 it.each(["LEAD_TIME","MEDIA_EXPIRED"] as const)("B9: a permanent claim refusal %s settles the intent",async reason=>{
  mocks.claim.mockRejectedValue(new SwelloAuthorizedClaimRefusal(reason));
  mocks.current.mockResolvedValue({id:"operation",state:"INTENT",version:0,firstAttemptAt:null,attemptToken:null,leaseExpiresAt:null,remoteContentId:null,remotePostId:null,scheduledPostId:"post"});
  expect(await run()).toMatchObject({status:"REFUSED",reason});
  expect(mocks.refuse).toHaveBeenCalledWith(mocks.tx,expect.anything(),expect.objectContaining({refusalCode:reason}));expect(fetcher).not.toHaveBeenCalled();
 });
 // ⛳ OWNER 2026-10-19: a post authorized (and paid) before the plan stopped
 // covering the deal is settled and refunded NOW with the reason and the ways
 // out. It used to map to SOURCE_CHANGED, sit as an intent holding its credits,
 // and fail ~2h before its slot with the lead-time sentence.
 it.each([["BOOSTED_DEAL_UNCOVERED",/Switch it to normal posting/],["BOOSTED_DEAL_UNPAID",/Top up your credits/]] as const)("a claim refused for an uncovered deal (%s) settles the intent with that reason",async(reason,copy)=>{
  mocks.claim.mockRejectedValue(new SwelloAuthorizedClaimRefusal(reason));
  mocks.current.mockResolvedValue({id:"operation",state:"INTENT",version:0,firstAttemptAt:null,attemptToken:null,leaseExpiresAt:null,remoteContentId:null,remotePostId:null,scheduledPostId:"post"});
  const result=await run();
  expect(result).toMatchObject({status:"REFUSED",reason,message:expect.stringMatching(copy)});
  expect(mocks.refuse).toHaveBeenCalledWith(mocks.tx,expect.anything(),expect.objectContaining({refusalCode:reason}));expect(fetcher).not.toHaveBeenCalled();
  expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({type:"POST_FAILED",title:"Boosted posting is paused on this UGC deal",body:expect.stringMatching(copy)}));
 });
 it("B9: a claim refused because a sibling was refused settles as SIBLING_REFUSED; without one it stays an intent",async()=>{
  mocks.claim.mockRejectedValue(new SwelloAuthorizedClaimRefusal("SOURCE_CHANGED"));
  mocks.current.mockResolvedValue({id:"operation",state:"INTENT",version:0,firstAttemptAt:null,attemptToken:null,leaseExpiresAt:null,remoteContentId:null,remotePostId:null,scheduledPostId:"post"});
  expect(await run()).toEqual({status:"SKIPPED",reason:"NOT_AUTHORIZED",detail:"SOURCE_CHANGED"});expect(mocks.refuse).not.toHaveBeenCalled();
  mocks.group.mockResolvedValue([{id:"operation",action:"SCHEDULE",revision:1,state:"INTENT",requestBody:{}},{id:"sibling",action:"SCHEDULE",revision:1,state:"REFUSED",requestBody:{}}]);
  expect(await run()).toMatchObject({status:"REFUSED",reason:"SIBLING_REFUSED"});expect(mocks.refuse).toHaveBeenCalledTimes(1);
 });
 it("D6: a refused trial reel sibling never strands this intent as SIBLING_REFUSED",async()=>{
  mocks.claim.mockRejectedValue(new SwelloAuthorizedClaimRefusal("SOURCE_CHANGED"));
  mocks.current.mockResolvedValue({id:"operation",state:"INTENT",version:0,firstAttemptAt:null,attemptToken:null,leaseExpiresAt:null,remoteContentId:null,remotePostId:null,scheduledPostId:"post"});
  mocks.group.mockResolvedValue([{id:"operation",action:"SCHEDULE",revision:1,state:"INTENT",requestBody:{}},{id:"ig",action:"SCHEDULE",revision:1,state:"REFUSED",refusalCode:"TRIAL_REEL_NOT_ELIGIBLE",remoteContentId:null,remotePostId:null,requestBody:{}}]);
  expect(await run()).toEqual({status:"SKIPPED",reason:"NOT_AUTHORIZED",detail:"SOURCE_CHANGED"});expect(mocks.refuse).not.toHaveBeenCalled();
 });
 it("a send just under three hours (the door's earliest slot, seconds later) is not refused for lead",async()=>{
  mocks.find.mockResolvedValue(make({...body,scheduled_for:new Date(+now+3*3_600_000-30_000).toISOString()}));expect(await run()).not.toEqual({status:"SKIPPED",reason:"LEAD_TIME"});
 });
 it("B9: lead consumed waiting for claim creates no POST and settles the held lease as REFUSED (nothing was sent)",async()=>{
  const clock=vi.fn().mockReturnValueOnce(now).mockReturnValue(new Date(+now+23*3_600_000));
  expect(await run(clock)).toMatchObject({status:"REFUSED",reason:"LEAD_TIME"});expect(fetcher).not.toHaveBeenCalled();expect(mocks.record).not.toHaveBeenCalled();
  expect(mocks.refuse).toHaveBeenCalledWith(mocks.tx,expect.objectContaining({id:"operation"}),expect.objectContaining({refusalCode:"LEAD_TIME"}));
 });
 it("passes exact version/hash/action to locked claim",async()=>{
  await run();expect(mocks.claim).toHaveBeenCalledWith("operation","creator",expect.any(Function),{version:0,requestHash:make().requestHash,action:"SCHEDULE"});
 });
 it("a lost CAS is a no-op",async()=>{mocks.claim.mockResolvedValue(null);expect(await run()).toEqual({status:"SKIPPED",reason:"NOT_CLAIMED"});expect(fetcher).not.toHaveBeenCalled();expect(mocks.record).not.toHaveBeenCalled();});
 it("locked authorization refusal makes no provider or receipt write, and a clearable one is not settled",async()=>{mocks.claim.mockRejectedValue(new SwelloAuthorizedClaimRefusal("FUNDING_CHANGED"));expect(await run()).toEqual({status:"SKIPPED",reason:"NOT_AUTHORIZED",detail:"FUNDING_CHANGED"});expect(fetcher).not.toHaveBeenCalled();expect(mocks.record).not.toHaveBeenCalled();expect(mocks.refuse).not.toHaveBeenCalled();});
 it("B9: media life consumed after lease never sends and settles the lease as REFUSED MEDIA_EXPIRED",async()=>{
  const clock=vi.fn().mockReturnValueOnce(now).mockReturnValue(new Date(+now+3_600_000));
  expect(await run(clock)).toMatchObject({status:"REFUSED",reason:"MEDIA_EXPIRED"});expect(fetcher).not.toHaveBeenCalled();expect(mocks.record).not.toHaveBeenCalled();
 });
 it.each(["scheduled", "queued", "assigned", "in progress"])("a matching %s response stores acceptance only",async status=>{
  fetcher.mockImplementation(async()=>{const payload=await response().json();payload.data.posts[0].status=status;return response({posts:payload.data.posts});});
  expect(await run()).toEqual({status:"RECEIPT_PENDING"});expect(mocks.record).toHaveBeenCalledWith({operationId:"operation",attemptToken:"lease-token",outcome:"RECEIPT_PENDING",remoteContentId:993,remotePostId:"remote",remoteScheduledFor:new Date(body.scheduled_for)},now);
 });
 it("persists the returned jittered time, not the requested time",async()=>{
  fetcher.mockImplementation(async()=>{const payload=await response().json();return response({posts:[{...payload.data.posts[0],scheduled_for:"2026-09-08T17:17:00Z",jitter_minutes:17}]});});
  await run();expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({remoteScheduledFor:new Date("2026-09-08T17:17:00Z")}),now);
 });
 it.each([
  {account_id:288}, {platform:"tiktok"}, {requested_for:"2026-09-08T18:00:00Z"},
  {client_reference:"foreign"}, {status:"failed"}, {status:"cancelled"}, {status:"invented"},
 ])("a nonmatching human-run receipt remains UNKNOWN without resend: %j",async patch=>{
  fetcher.mockImplementation(async()=>{const payload=await response().json();return response({posts:[{...payload.data.posts[0],status:"assigned",...patch}]});});
  expect(await run()).toEqual({status:"UNKNOWN"});
  expect(mocks.record).toHaveBeenCalledWith({operationId:"operation",attemptToken:"lease-token",outcome:"UNKNOWN",remoteContentId:undefined,remotePostId:undefined},now);
  mocks.claim.mockResolvedValue(null);
  expect(await run()).toEqual({status:"SKIPPED",reason:"NOT_CLAIMED"});
  expect(fetcher).toHaveBeenCalledTimes(1);
 });
 it("echoed conflicting client reference stays UNKNOWN",async()=>{fetcher.mockImplementation(async()=>response({client_reference:"foreign"}));expect(await run()).toEqual({status:"UNKNOWN"});});
 it("changed body after preflight never sends",async()=>{mocks.claim.mockResolvedValue({...make({...body,caption:"changed"}),attemptToken:"lease-token"});expect(await run()).toEqual({status:"UNKNOWN"});expect(fetcher).not.toHaveBeenCalled();});
 it("unknown local input after claim is not a refund or retry",async()=>{const invalid={...body,video_url:"not-a-url"};mocks.find.mockResolvedValue(make(invalid));mocks.claim.mockResolvedValue({...make(invalid),attemptToken:"lease-token"});expect(await run()).toEqual({status:"UNKNOWN"});expect(fetcher).not.toHaveBeenCalled();});
 it("local persistence failure after HTTP success is thrown, never false receipt success",async()=>{
  mocks.record.mockRejectedValue(new Error("synthetic commit failure"));await expect(run()).rejects.toThrow("synthetic commit failure");expect(fetcher).toHaveBeenCalledTimes(1);
 });
});

describe("send-time posting window and spacing re-check (incident 2026-10-04)",()=>{
 // 10:16Z is 06:16 EDT: before Swello's 08:00 ET window opens.
 const early={...body,scheduled_for:"2026-09-08T10:16:00Z"};
 const windowLog="The posting partner would not accept this time: Boosted posts go out between 8 AM and 2 AM Eastern. Reschedule to Tue, Sep 8, 8:00 AM ET or later.";
 const withSlot=(requestBody:Record<string,unknown>)=>{const op={...make(requestBody),scheduledPostId:"post",accountMapping:{platform:"INSTAGRAM",connectedAccountId:"account"}};mocks.find.mockResolvedValue(op);mocks.claim.mockResolvedValue({...op,version:1,attemptToken:"lease-token"});};
 it("outside the window: no Swello call; REFUSED + target FAILED + post rolled up + WARN log in one transaction; creator notified once",async()=>{
  withSlot(early);
  expect(await run()).toEqual({status:"REFUSED",reason:"BOOSTED_OUTSIDE_POSTING_WINDOW",message:windowLog});
  expect(fetcher).not.toHaveBeenCalled();
  expect(mocks.record).not.toHaveBeenCalled();
  expect(mocks.refuse).toHaveBeenCalledWith(mocks.tx,expect.objectContaining({id:"operation"}),{refusalCode:"BOOSTED_OUTSIDE_POSTING_WINDOW",level:"WARN",message:windowLog});
  expect(mocks.notify).toHaveBeenCalledTimes(1);
  expect(mocks.notify).toHaveBeenCalledWith({userId:"creator",type:"POST_FAILED",title:"Choose a new time for your Boosted post",body:`${windowLog} Nothing was posted.`,linkUrl:"/posts/post",dedupeKey:"swello-refused:post:r1"});
 });
 it("idempotent: an operation another call already settled is neither failed nor notified again",async()=>{
  withSlot(early);
  mocks.current.mockResolvedValue({id:"operation",state:"REFUSED",attemptToken:"lease-token",remoteContentId:null,remotePostId:null});
  expect((await run()).status).toBe("REFUSED");
  expect(mocks.refuse).not.toHaveBeenCalled();expect(mocks.notify).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
 });
 it("a stale lease (another attempt holds it) settles nothing",async()=>{
  withSlot(early);
  mocks.current.mockResolvedValue({id:"operation",state:"ATTEMPTING",attemptToken:"someone-else",remoteContentId:null,remotePostId:null});
  await run();
  expect(mocks.refuse).not.toHaveBeenCalled();expect(mocks.notify).not.toHaveBeenCalled();
 });
 it("too close to a sibling on the same remote account: no Swello call, REFUSED",async()=>{
  withSlot(body); // 13:00 ET, inside the window
  const executeRaw=vi.fn(async()=>1);
  Object.assign(mocks.tx,{$executeRaw:executeRaw,connectedAccount:{findMany:async()=>[{platform:"INSTAGRAM",platformUserId:"partner:swello:287",username:"fixture"}]},
   postTarget:{findMany:async()=>[{scheduledPost:{scheduledAt:new Date("2026-09-08T15:00:00Z")},connectedAccount:{username:"fixture"}}]}});
  const result=await run();
  expect(result).toMatchObject({status:"REFUSED",reason:"BOOSTED_POSTS_TOO_CLOSE"});
  expect(executeRaw).toHaveBeenCalledTimes(1);
  expect(fetcher).not.toHaveBeenCalled();
  expect(mocks.refuse.mock.calls[0][2].message).toBe("The posting partner would not accept this time: Boosted posts on @fixture need 6 hours between them. Reschedule to Tue, Sep 8, 5:00 PM ET or later.");
 });
 it("a clear slot is sent unchanged and settles nothing",async()=>{
  withSlot(body);
  expect(await run()).toEqual({status:"RECEIPT_PENDING"});
  expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).scheduled_for).toBe(body.scheduled_for);
  expect(mocks.refuse).not.toHaveBeenCalled();expect(mocks.notify).not.toHaveBeenCalled();
 });
});

describe("B3: Swello's documented definitive errors (spec §3)",()=>{
 const reply=(status:number,payload:unknown,headers:Record<string,string>={})=>fetcher.mockResolvedValue(new Response(JSON.stringify(payload),{status,headers}));
 it.each([
  [400,{error:{code:"video_unreachable",message:"provider-secret-text"}},"VIDEO_UNREACHABLE"],
  [400,{error:{code:"account_unschedulable"}},"ACCOUNT_UNSCHEDULABLE"],
  [400,{error:{code:"scheduled_too_soon"}},"SCHEDULED_TOO_SOON"],
  [401,{error:{code:"unauthorized"}},"UNAUTHORIZED"],
  [404,{error:{code:"not_found"}},"REMOTE_NOT_FOUND"],
 ])("HTTP %s is REFUSED with its code: target FAILED, creator told once, no UNKNOWN, no resend",async(status,payload,code)=>{
  reply(status,payload);
  const result=await run();
  expect(result).toMatchObject({status:"REFUSED",reason:code});
  // The reply's message reaches a toast: a sentence, never the code.
  expect((result as {message:string}).message).not.toContain(code);
  expect(mocks.refuse).toHaveBeenCalledWith(mocks.tx,expect.objectContaining({id:"operation"}),expect.objectContaining({refusalCode:code}));
  expect(mocks.record).not.toHaveBeenCalled();
  expect(mocks.notify).toHaveBeenCalledTimes(1);
  expect(mocks.notify.mock.calls[0][0]).toMatchObject({userId:"creator",type:"POST_FAILED",linkUrl:"/posts/post",dedupeKey:"swello-refused:post:r1"});
  // Human copy only: never the raw code or the provider's free text.
  const notice=String(mocks.notify.mock.calls[0][0].body);
  expect(notice).not.toContain(code);expect(notice).not.toContain("provider-secret-text");expect(notice.length).toBeGreaterThan(20);
  expect(fetcher).toHaveBeenCalledTimes(1);
 });
 it("a 400 without Swello's envelope is not proof: it stays UNKNOWN",async()=>{
  fetcher.mockResolvedValue(new Response("<html>bad gateway</html>",{status:400}));
  expect(await run()).toEqual({status:"UNKNOWN"});expect(mocks.refuse).not.toHaveBeenCalled();
  expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({outcome:"UNKNOWN"}),now);expect(mocks.record.mock.calls[0][0].retry).toBeUndefined();
 });
 it.each([
  [429,{error:{code:"rate_limited"}},{"Retry-After":"90"},"RATE_LIMITED",90_000],
  [503,{error:{code:"temporarily_unavailable"}},{},"TEMPORARILY_UNAVAILABLE",30_000],
 ])("HTTP %s is parked for a checked retry after Retry-After, never REFUSED or resent now",async(status,payload,headers,code,wait)=>{
  reply(status,payload,headers);
  expect(await run()).toEqual({status:"UNKNOWN"});
  expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({outcome:"UNKNOWN",retry:{code,notBefore:new Date(+now+wait)}}),now);
  expect(mocks.refuse).not.toHaveBeenCalled();expect(mocks.notify).not.toHaveBeenCalled();expect(fetcher).toHaveBeenCalledTimes(1);
 });
 it("a timeout or transport loss stays UNKNOWN with no retry marker",async()=>{
  fetcher.mockRejectedValue(new TypeError("socket hang up"));
  expect(await run()).toEqual({status:"UNKNOWN"});
  expect(mocks.record.mock.calls[0][0]).toMatchObject({outcome:"UNKNOWN"});expect(mocks.record.mock.calls[0][0].retry).toBeUndefined();
 });
});

describe("B4: a validated POST receipt is confirmed at once",()=>{
 it("confirms from the receipt's remote IDs right after recording it",async()=>{
  expect(await run()).toEqual({status:"RECEIPT_PENDING"});
  expect(mocks.confirm).toHaveBeenCalledWith({operationId:"operation",clientReference:"reference",remoteAccountId:287,remoteContentId:993,remotePostId:"remote"},now);
  expect(mocks.record.mock.invocationCallOrder[0]).toBeLessThan(mocks.confirm.mock.invocationCallOrder[0]);
 });
 it("a failed confirmation never changes the send outcome",async()=>{
  mocks.confirm.mockRejectedValue(new Error("RECEIPT_MISMATCH"));
  expect(await run()).toEqual({status:"RECEIPT_PENDING"});
 });
 it("an uncertain reply is never confirmed",async()=>{
  fetcher.mockRejectedValue(new TypeError("lost"));await run();expect(mocks.confirm).not.toHaveBeenCalled();
 });
});

describe("B11: needs_confirmation tells the creator once per operation",()=>{
 it("one notification naming the warning, no resend",async()=>{
  fetcher.mockResolvedValue(new Response(JSON.stringify({error:{code:"needs_confirmation"},warnings:[{code:"duplicate_video"}]}),{status:409}));
  mocks.record.mockResolvedValue({state:"CONFIRMATION_REQUIRED"});
  expect(await run()).toEqual({status:"CONFIRMATION_REQUIRED"});
  expect(mocks.notify).toHaveBeenCalledTimes(1);
  expect(mocks.notify.mock.calls[0][0]).toMatchObject({userId:"creator",type:"POST_NEEDS_RESCHEDULE",title:"Confirm your Boosted post",linkUrl:"/posts/post",dedupeKey:"swello-needs-confirmation:operation"});
  expect(mocks.notify.mock.calls[0][0].body).toContain("already posted");
 });
 it("no confirmation notice when a concurrent receipt won",async()=>{
  fetcher.mockResolvedValue(new Response(JSON.stringify({error:{code:"needs_confirmation"},warnings:[{code:"duplicate_video"}]}),{status:409}));
  mocks.record.mockResolvedValue({state:"RECEIPT_CONFIRMED"});
  await run();expect(mocks.notify).not.toHaveBeenCalled();
 });
});

describe("a presigned URL is signed at send time, never read from the row",()=>{
 const sent=()=>JSON.parse(String(fetcher.mock.calls[0][1]?.body));
 it("signs the stamped storage path once, right before the POST, and sends that URL",async()=>{
  expect(await run()).toEqual({status:"RECEIPT_PENDING"});
  expect(sign).toHaveBeenCalledTimes(1);expect(sign).toHaveBeenCalledWith("videos/creator/final.mp4",3600);
  expect(sign.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.claim.mock.invocationCallOrder[0]);
  expect(sign.mock.invocationCallOrder[0]).toBeLessThan(fetcher.mock.invocationCallOrder[0]);
  expect(sent()).toEqual({...body,video_url:FRESH,client_reference:"reference"});
  // The row's body is untouched: the signature lives only in the request.
  expect(JSON.stringify(mocks.record.mock.calls)).not.toMatch(/X-Amz-/);
 });
 it("a legacy row whose body holds an old presigned URL still dispatches, with a fresh one",async()=>{
  const stale="https://media.example.invalid/final.mp4?X-Amz-Expires=3600&X-Amz-Date=20260901T000000Z&X-Amz-Signature=expired";
  const legacy=make({...body,video_url:stale});
  mocks.find.mockResolvedValue(legacy);mocks.claim.mockResolvedValue({...legacy,version:1,attemptToken:"lease-token"});
  expect(await run()).toEqual({status:"RECEIPT_PENDING"});
  expect(sent().video_url).toBe(FRESH);expect(String(fetcher.mock.calls[0][1]?.body)).not.toContain("expired");
 });
 // Nothing was sent, so a failed signature is a definite no-send, settled at
 // once with the lease (B9), never an UNKNOWN that holds the credits.
 it("a failed signature sends nothing and settles the lease as REFUSED MEDIA_EXPIRED",async()=>{
  sign.mockRejectedValue(new Error("storage down"));
  expect(await run()).toMatchObject({status:"REFUSED",reason:"MEDIA_EXPIRED"});expect(fetcher).not.toHaveBeenCalled();expect(mocks.record).not.toHaveBeenCalled();
  expect(mocks.refuse).toHaveBeenCalledTimes(1);expect(mocks.refuse.mock.calls[0][2]).toMatchObject({refusalCode:"MEDIA_EXPIRED"});
 });
 it("a stamp that names no storage path sends nothing and settles as REFUSED MEDIA_EXPIRED",async()=>{
  const operation=structuredClone(make());
  Reflect.deleteProperty(operation.authorizationSnapshot.source.video,"storagePath");
  operation.authorizationSnapshot.sourceHash=hash(operation.authorizationSnapshot.source);operation.authorizationSnapshot.media.sourceHash=hash(operation.authorizationSnapshot.source.video);
  mocks.find.mockResolvedValue(operation);mocks.claim.mockResolvedValue({...operation,version:1,attemptToken:"lease-token"});
  expect(await run()).toMatchObject({status:"REFUSED",reason:"MEDIA_EXPIRED"});expect(sign).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();expect(mocks.record).not.toHaveBeenCalled();
 });
});
