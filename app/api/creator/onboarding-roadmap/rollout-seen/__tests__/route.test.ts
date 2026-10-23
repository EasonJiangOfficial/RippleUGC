import {beforeEach, expect, it, vi} from "vitest";
const f=vi.hoisted(()=>({acting:vi.fn(),guard:vi.fn(),write:vi.fn(),read:vi.fn()}));
vi.mock("@/lib/community/acting-user",()=>({resolveActingUserId:f.acting}));
vi.mock("@/lib/admin/impersonation",()=>({guardAdminImpersonation:f.guard}));
vi.mock("@/lib/prisma",()=>({prisma:{user:{updateMany:f.write,findFirst:f.read}}}));
import {POST} from "../route";
const version="2026-09-07T07:00:00.000Z";
const request=(body:unknown={version})=>new Request("http://localhost/api/creator/onboarding-roadmap/rollout-seen",{method:"POST",body:JSON.stringify(body)});
beforeEach(()=>{vi.resetAllMocks();f.acting.mockResolvedValue({actingUserId:"self",impersonating:false});f.guard.mockResolvedValue(null);f.write.mockResolvedValue({count:1});f.read.mockResolvedValue({roadmapRolloutSeenOfferAt:new Date(version)});});
it("writes only the presentation stamp for the authenticated creator and exact resolved rollout",async()=>{
 expect((await POST(request())).status).toBe(200);
 const query=f.write.mock.calls[0][0];
 expect(query.data).toEqual({roadmapRolloutSeenOfferAt:new Date(version)});
 expect(query.where).toMatchObject({id:"self",role:"CREATOR",isCoachingAccount:false,creatorTrialOfferAt:new Date(version),adminRole:"USER",adminCapabilities:{isEmpty:true}});
 expect(query.where.AND[0]).toEqual({OR:[{creatorTrialAcceptedAt:{not:null}},{creatorTrialCompletedAt:{not:null}}]});
 expect(query.where.AND[1]).toEqual({OR:[{roadmapRolloutSeenOfferAt:null},{roadmapRolloutSeenOfferAt:{not:new Date(version)}}]});
});
it.each(["admin","community"])("refuses %s impersonation before any write",async kind=>{
 if(kind==="admin")f.guard.mockResolvedValue(new Response(null,{status:403}));else f.acting.mockResolvedValue({actingUserId:"other",impersonating:true});
 expect((await POST(request())).status).toBe(403);expect(f.write).not.toHaveBeenCalled();
});
it("refuses unauthenticated visitors",async()=>{f.acting.mockResolvedValue({error:new Response(null,{status:401})});expect((await POST(request())).status).toBe(401);expect(f.write).not.toHaveBeenCalled();});
it.each([{version,userId:"other"},{version:"not-a-date"},{version:"2999-01-01T00:00:00.000Z"}])("rejects untrusted or future input %j",async body=>{expect((await POST(request(body))).status).toBeGreaterThanOrEqual(400);expect(f.write).not.toHaveBeenCalled();});
it("does not report success when a stale version or unresolved offer prevented the write",async()=>{f.write.mockResolvedValue({count:0});f.read.mockResolvedValue({roadmapRolloutSeenOfferAt:null});expect((await POST(request())).status).toBe(409);});
it("a concurrent repeat with the committed receipt is idempotent",async()=>{f.write.mockResolvedValue({count:0});expect((await POST(request())).status).toBe(200);});
