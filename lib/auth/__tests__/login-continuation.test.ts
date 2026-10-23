import { beforeEach, describe, expect, it, vi } from "vitest";
const f=vi.hoisted(()=>({find:vi.fn()}));
vi.mock("@/lib/prisma",()=>({prisma:{user:{findUnique:f.find}}}));
import { resolveServerLoginDestination } from "../login-continuation";
import { loginContinuationHref, safeLoginDestination } from "../login-continuation-href";
const now=new Date("2026-09-07T12:00:00Z");
const user=()=>({role:"CREATOR",orgType:"BRAND",isCoachingAccount:false,isCreatorEnabled:false,adminRole:"USER",adminCapabilities:[],plan:"MAX",creatorTrialOfferAt:new Date("2026-09-07T07:00:00Z"),creatorTrialAcceptedAt:null,creatorTrialCompletedAt:null,teamMemberships:[]});
beforeEach(()=>{vi.resetAllMocks();f.find.mockResolvedValue(user());});
describe("post-login creator offer",()=>{
 it.each(["/community-view/catalyst","/onboarding","/pricing","/posts/create"])("offers before callback %s",async next=>{expect(await resolveServerLoginDestination("u1",next,now)).toBe("/pricing/decide");});
 it("preserves the callback for paid legacy creators",async()=>{
   f.find.mockResolvedValue({...user(),stripeSubscriptionId:"sub_legacy",creatorMemberships:[{brandId:"catalyst"}]});
   expect(await resolveServerLoginDestination("u1","/community-view/catalyst",now)).toBe("/community-view/catalyst");
   expect(f.find.mock.calls[0][0].select.stripeSubscriptionId).toBe(true);
 });
 it("lets a paid Lite creator with an old unaccepted offer reach home",async()=>{
   const stored = {...user(),plan:"LITE",stripeSubscriptionId:"sub_paid_lite",trialDecisionMade:true};
   f.find.mockImplementation(async ({select}:{select:Record<string,unknown>})=>
     Object.fromEntries(Object.keys(select).map(key=>[key,(stored as Record<string,unknown>)[key]])));
   expect(await resolveServerLoginDestination("quadri-like",null,new Date("2026-09-26T12:00:00Z"))).toBe("/posts/create");
 });
 it("never sends a real ADMIN role to the decide screen, even on a creator FREE plan",async()=>{
   f.find.mockResolvedValue({...user(),plan:"FREE",adminRole:"ADMIN",stripeSubscriptionId:null});
   expect(await resolveServerLoginDestination("u1","/posts/create",now)).toBe("/posts/create");
 });
 it("offers unpaid Catalyst creators a trial; creator membership is not staff",async()=>{
   f.find.mockResolvedValue({...user(),stripeSubscriptionId:null,creatorMemberships:[{brandId:"catalyst"}]});
   expect(await resolveServerLoginDestination("u1","/community-view/catalyst",now)).toBe("/pricing/decide");
 });
 it.each([{creatorTrialAcceptedAt:now,roadmapRolloutSeenOfferAt:new Date("2026-09-07T07:00:00Z")},{creatorTrialCompletedAt:now,roadmapRolloutSeenOfferAt:new Date("2026-09-07T07:00:00Z")},{creatorTrialOfferAt:null},{creatorTrialOfferAt:new Date("2026-09-08T00:00:00Z")}])("honors callbacks after resolved/unavailable offer %j",async patch=>{f.find.mockResolvedValue({...user(),...patch});expect(await resolveServerLoginDestination("u1","/community-view/catalyst",now)).toBe("/community-view/catalyst");});
 it.each([
  [{role:"BRAND",isCreatorEnabled:true},"/brand/dashboard"],
  [{plan:"ADMIN",adminRole:"ADMIN"},"/posts/create"],
  [{isCoachingAccount:true},"/posts/create"],
  [{teamMemberships:[{role:"EDITOR",brand:{orgType:"BRAND"}}]},"/editor"],
  [{teamMemberships:[{role:"VA",brand:{orgType:"BRAND"}}]},"/va"],
 ] as const)("preserves staff/admin/org home %j",async(patch,expected)=>{f.find.mockResolvedValue({...user(),...patch});expect(await resolveServerLoginDestination("u1",null,now)).toBe(expected);});
 it("does not honor callback when the server read fails",async()=>{f.find.mockRejectedValue(new Error("db down"));await expect(resolveServerLoginDestination("u1","/community-view/catalyst",now)).rejects.toThrow();});
 it("refuses a deleted session user",async()=>{f.find.mockResolvedValue(null);await expect(resolveServerLoginDestination("missing","/posts/create",now)).rejects.toThrow();});
});
describe("continuation URL safety",()=>{
 it.each(["https://evil.example","//evil.example","/login?callbackUrl=/auth/continue","/auth/continue?next=/login","/%61uth/continue","/api/auth/signout"])("does not nest or redirect externally: %s",raw=>{expect(safeLoginDestination(raw)).toBe("/posts/create");});
 it("encodes a safe callback as one query value",()=>{const href=loginContinuationHref("/community-view/c1?tab=posts&x=1");expect(new URL(href,"https://app.test").searchParams.get("next")).toBe("/community-view/c1?tab=posts&x=1");});
});

it.each(["creatorTrialAcceptedAt", "creatorTrialCompletedAt"])("opens the roadmap once after %s instead of an old community callback", async field => {
 f.find.mockResolvedValue({...user(), [field]: now});
 expect(await resolveServerLoginDestination("u1", "/community-view/catalyst", now)).toBe("/roadmap");
});

 it("keeps the free editor application reachable without accepting a creator trial",async()=>{
 expect(await resolveServerLoginDestination("u1","/become-editor",now)).toBe("/become-editor");
 expect(await resolveServerLoginDestination("u1","/become-editor/../posts/create",now)).toBe("/pricing/decide");
 });
