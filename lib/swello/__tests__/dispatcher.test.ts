import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks=vi.hoisted(()=>({find:vi.fn(),claim:vi.fn(),record:vi.fn()}));
const swelloSwitch = vi.hoisted(() => ({ enabled: true }));
// ⛳ MOVED TO THE NEW RULING (2026-09-11): the Swello gate is
// `SiteSettings.swelloEnabled`, one admin kill switch, not the five
// `SWELLO_*_ENABLED` env flags this file used to stub. Owner: *"have a kill
// switch on admin dashboard not set as an env"*. Every assertion below is the
// one it always made; only the lever it pulls has changed.
vi.mock("@/lib/site-settings", () => ({ getSwelloEnabled: vi.fn(async () => swelloSwitch.enabled) }));

vi.mock("@/lib/prisma",()=>({prisma:{swelloOperation:{findUnique:mocks.find}}}));
vi.mock("../operation-journal",async original=>{
 const actual=await original<typeof import("../operation-journal")>();
 return {...actual,recordSwelloAttempt:mocks.record};
});
vi.mock("../authorized-claim",async original=>{
 const actual=await original<typeof import("../authorized-claim")>();
 return {...actual,claimAuthorizedSwelloSchedule:mocks.claim};
});
import { dispatchSwelloSchedule } from "../dispatcher";
import { canonicalSwelloRequest } from "../operation-journal";
import { SwelloAuthorizedClaimRefusal } from "../authorized-claim";
const now=new Date("2026-09-07T17:00:00Z");
const body={accounts:[287],video_url:"https://media.example.invalid/final.mp4",caption:"  exact\ncaption  ",scheduled_for:"2026-09-08T17:00:00Z"};
const hash=(value:unknown)=>createHash("sha256").update(canonicalSwelloRequest(value)).digest("hex");
const source={kind:"ripple-swello-source-v2",video:{id:"synthetic-video"}};
const authorization=(requestBody:Record<string,unknown>)=>({kind:"ripple-swello-authorized-v1",groupId:"625a5a9e-3905-4a94-9e6b-fcabcfaa3ea1",revision:1,source,sourceHash:hash(source),expectedOperationCount:1,operationIds:["operation"],operationHashes:{operation:hash(requestBody)},media:{issuedAt:now.toISOString(),expiresAt:new Date(+now+3_600_000).toISOString(),sourceHash:hash(source.video)},credit:{accountId:"credit",required:0.5,charged:0.5,refunded:0}});
const make=(requestBody: Record<string,unknown> = body)=>({id:"operation",action:"SCHEDULE",version:0,requestBody,authorizationSnapshot:authorization(requestBody),requestHash:createHash("sha256").update(canonicalSwelloRequest(requestBody)).digest("hex"),remoteAccountId:287,clientReference:"reference",idempotencyKey:"immutable-key",accountMapping:{platform:"INSTAGRAM"}});
const fetcher=vi.fn<typeof fetch>();
const run=(clock=()=>now)=>dispatchSwelloSchedule({operationId:"operation",userId:"creator"},{fetch:fetcher,now:clock});
const response=(over={})=>new Response(JSON.stringify({data:{object:"schedule",content_id:993,video:{url:body.video_url,bytes:100,source_url:null},posts:[{id:"remote",platform:"instagram",account:"fixture",account_id:287,status:"queued",scheduled_for:body.scheduled_for,requested_for:body.scheduled_for,jitter_minutes:0,post_date:"2026-09-08"}],warnings:[],...over}}),{status:200});
beforeEach(()=>{
 swelloSwitch.enabled=true;vi.stubEnv("SWELLO_API_KEY","synthetic-key");
 mocks.find.mockReset().mockResolvedValue(make());mocks.claim.mockReset().mockImplementation(async()=>({...make(),version:1,attemptToken:"lease-token"}));mocks.record.mockReset().mockResolvedValue({});
 fetcher.mockReset().mockImplementation(async()=>response());
});
afterEach(()=>vi.unstubAllEnvs());
describe("schedule dispatcher fail-closed boundaries",()=>{
 it.each(["posts_too_close", "outside_posting_window", "drive_url", "facebook_not_linked", "duplicate_video"])("records documented %s warning without raw content or resend",async code=>{
  fetcher.mockResolvedValue(new Response(JSON.stringify({error:{code:"needs_confirmation",message:"private"},warnings:[{code,message:"secret"}]}),{status:409}));
  mocks.record.mockResolvedValue({state:"CONFIRMATION_REQUIRED"});
  expect(await run()).toEqual({status:"CONFIRMATION_REQUIRED"});
  expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({outcome:"CONFIRMATION_REQUIRED"}),now);
  expect(JSON.stringify(mocks.record.mock.calls)).not.toMatch(/private|secret|posts_too_close/);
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
 // ⛳ MOVED: the four env spellings ("false", "1", "TRUE", unset) collapsed into
 // one boolean column, so the case that proved "only the exact string true
 // enables" now proves the one thing that can still be wrong — OFF must return
 // before any database read or HTTP.
 it("the switch off returns before any database read",async()=>{
  swelloSwitch.enabled=false;expect(await run()).toEqual({status:"SKIPPED",reason:"DISABLED_OR_UNCONFIGURED"});expect(mocks.find).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
 });
 it("blank key returns before DB read",async()=>{vi.stubEnv("SWELLO_API_KEY","  ");await run();expect(mocks.find).not.toHaveBeenCalled();});
 it.each([
  {accounts:[287,288]}, {accounts:[288]}, {client_reference:"different"}, {facebook_crosspost:true}, {force:true},
 ])("rejects unbound or unsupported request before claim %j",async patch=>{
  mocks.find.mockResolvedValue(make({...body,...patch}));expect(await run()).toEqual({status:"SKIPPED",reason:"INVALID_BINDING"});expect(mocks.claim).not.toHaveBeenCalled();expect(fetcher).not.toHaveBeenCalled();
 });
 it("rejects body corruption before claiming",async()=>{mocks.find.mockResolvedValue({...make(),requestHash:"wrong"});expect((await run()).status).toBe("SKIPPED");expect(mocks.claim).not.toHaveBeenCalled();});
 it("does not claim PATCH operations",async()=>{mocks.find.mockResolvedValue({...make(),action:"PATCH"});expect(await run()).toEqual({status:"SKIPPED",reason:"UNSUPPORTED_INTENT"});expect(mocks.claim).not.toHaveBeenCalled();});
 it.each([new Date(+now+7_199_999).toISOString(),new Date(+now+120*86_400_000+1).toISOString(),"bad"])("rejects lead outside known bounds %s",async scheduled_for=>{
  mocks.find.mockResolvedValue(make({...body,scheduled_for}));expect(await run()).toEqual({status:"SKIPPED",reason:"LEAD_TIME"});expect(mocks.claim).not.toHaveBeenCalled();
 });
 it("lead consumed waiting for claim creates no POST and remains UNKNOWN",async()=>{
  const clock=vi.fn().mockReturnValueOnce(now).mockReturnValue(new Date(+now+23*3_600_000));
  expect(await run(clock)).toEqual({status:"UNKNOWN"});expect(fetcher).not.toHaveBeenCalled();expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({outcome:"UNKNOWN"}),expect.any(Date));
 });
 it("passes exact version/hash/action to locked claim",async()=>{
  await run();expect(mocks.claim).toHaveBeenCalledWith("operation","creator",expect.any(Function),{version:0,requestHash:make().requestHash,action:"SCHEDULE"});
 });
 it("a lost CAS is a no-op",async()=>{mocks.claim.mockResolvedValue(null);expect(await run()).toEqual({status:"SKIPPED",reason:"NOT_CLAIMED"});expect(fetcher).not.toHaveBeenCalled();expect(mocks.record).not.toHaveBeenCalled();});
 it("locked authorization refusal makes no provider or receipt write",async()=>{mocks.claim.mockRejectedValue(new SwelloAuthorizedClaimRefusal("FUNDING_CHANGED"));expect(await run()).toEqual({status:"SKIPPED",reason:"NOT_AUTHORIZED"});expect(fetcher).not.toHaveBeenCalled();expect(mocks.record).not.toHaveBeenCalled();});
 it("media life consumed after lease never sends and remains UNKNOWN",async()=>{
  const clock=vi.fn().mockReturnValueOnce(now).mockReturnValue(new Date(+now+3_600_000));
  expect(await run(clock)).toEqual({status:"UNKNOWN"});expect(fetcher).not.toHaveBeenCalled();expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({outcome:"UNKNOWN"}),expect.any(Date));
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
 /** ⛳ MOVED FROM UNKNOWN TO REFUSED (this commit). This case used to pin
  * "local client input rejected after the claim stays UNKNOWN". UNKNOWN never
  * reconciles and never releases, so a body the client will reject forever sat
  * charged and un-replaceable for good. The client raises outcome REFUSED only
  * before it calls fetch, so nothing can have landed remotely — the one
  * definitive no-write verdict this dispatcher can reach. What the old case
  * really guarded is unchanged and still asserted here: no resend, and no
  * refund (there is no refund action to reach; the row only carries evidence). */
 const unsendable=(patch:Record<string,unknown>)=>{const invalid={...body,...patch};mocks.find.mockResolvedValue(make(invalid));mocks.claim.mockResolvedValue({...make(invalid),attemptToken:"lease-token"});};
 it.each([{caption:"   "},{unsupported_field:"x"}])("a locally rejected immutable payload %j is a definitive refusal, not a silent charge",async patch=>{
  unsendable(patch);mocks.record.mockResolvedValue({state:"REFUSED"});
  expect(await run()).toEqual({status:"REFUSED"});expect(fetcher).not.toHaveBeenCalled();
  expect(mocks.record).toHaveBeenCalledWith({operationId:"operation",attemptToken:"lease-token",outcome:"REFUSED",remoteContentId:undefined,remotePostId:undefined,refusalCode:"REFUSED_BEFORE_SEND"},now);
  mocks.claim.mockResolvedValue(null);await run();expect(fetcher).not.toHaveBeenCalled();
 });
 it("a refusal never overwrites retained acceptance evidence",async()=>{
  unsendable({caption:"   "});mocks.record.mockResolvedValue({state:"RECEIPT_PENDING"});
  expect(await run()).toEqual({status:"RECEIPT_PENDING"});
 });
 /** ⚠️ NOT A REFUSAL, ON PURPOSE. `lib/swello/client.ts:23-29` lets a raw
  * TypeError ("Invalid URL") escape `safeParse` for a malformed `video_url`,
  * because the zod refinement still runs `new URL(value)` after `.url()` has
  * already failed. That error is not the client's typed no-send verdict, so it
  * proves nothing and stays UNKNOWN. The client fix is outside this lane; this
  * case pins the safe direction until it lands. */
 it("a raw local exception is not evidence and stays UNKNOWN",async()=>{
  unsendable({video_url:"not-a-url"});
  expect(await run()).toEqual({status:"UNKNOWN"});expect(fetcher).not.toHaveBeenCalled();
  expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({outcome:"UNKNOWN"}),now);
 });
 /** ⛔ NO GENERIC 4xx AUTHORIZES A REFUND (docs/integrations/SWELLO-DISPATCHER-VERIFICATION.md:11).
  * Every one of these could mean the schedule landed, so every one stays UNKNOWN
  * and carries no refusal evidence at all. */
 it.each([400,401,403,404,409,422,423,429,500,502,503])("HTTP %s stays UNKNOWN and never records a refusal",async status=>{
  fetcher.mockResolvedValue(new Response(JSON.stringify({error:{code:"rejected",message:"private"}}),{status,...(status===429?{headers:{"retry-after":"5"}}:{})}));
  expect(await run()).toEqual({status:"UNKNOWN"});
  expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({outcome:"UNKNOWN"}),now);
  expect(JSON.stringify(mocks.record.mock.calls)).not.toMatch(/REFUSED|private/);
 });
 it.each(["transport","malformed 2xx"])("an uncertain %s outcome stays UNKNOWN",async kind=>{
  fetcher.mockImplementation(kind==="transport"?async()=>{throw new TypeError("network down");}:async()=>new Response("{}",{status:200}));
  expect(await run()).toEqual({status:"UNKNOWN"});
  expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({outcome:"UNKNOWN"}),now);
 });
 it("local persistence failure after HTTP success is thrown, never false receipt success",async()=>{
  mocks.record.mockRejectedValue(new Error("synthetic commit failure"));await expect(run()).rejects.toThrow("synthetic commit failure");expect(fetcher).toHaveBeenCalledTimes(1);
 });
});
