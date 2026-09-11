import { beforeEach, afterEach, expect, it, vi } from "vitest";
const f=vi.hoisted(()=>({auth:vi.fn(),verify:vi.fn(),creators:vi.fn()}));
const swelloSwitch = vi.hoisted(() => ({ enabled: true }));
// ⛳ MOVED TO THE NEW RULING (2026-09-11): the gate is the ONE admin kill switch
// `SiteSettings.swelloEnabled`, not `SWELLO_ACCOUNT_SYNC_ENABLED`. The two
// refusal reasons this route reports — "disabled" vs "missing_configuration" —
// are unchanged and still separately exercised: the switch and the credential
// are different questions, and `SWELLO_API_KEY` stays in the environment.
vi.mock("@/lib/site-settings", () => ({ getSwelloEnabled: vi.fn(async () => swelloSwitch.enabled) }));

vi.mock("@/lib/admin-auth",()=>({requireAdmin:f.auth}));
vi.mock("@/lib/swello/client",()=>({SwelloClient:class {creators=f.creators;}}));
vi.mock("@/lib/swello/account-mapping",async importOriginal=>({...await importOriginal<object>(),verifySwelloCreatorMapping:f.verify}));
import { POST } from "../route";
const call=(body:unknown={creatorUserId:"creator",remoteCreatorId:10})=>POST(new Request("http://localhost/api/admin/campaigns/c1/swello-mapping",{method:"POST",body:JSON.stringify(body)}),{params:Promise.resolve({id:"c1"})});
beforeEach(()=>{vi.resetAllMocks();swelloSwitch.enabled=true;vi.stubEnv("SWELLO_API_KEY","synthetic-test-key");f.auth.mockResolvedValue({userId:"real-admin",error:null});f.creators.mockResolvedValue({data:{creators:[],unassigned_accounts:[]}});f.verify.mockResolvedValue({id:"m1",campaignId:"c1",remoteCreatorId:10});});
afterEach(()=>vi.unstubAllEnvs());
it.each([401,403])("denies %s before provider or database writes",async status=>{
 f.auth.mockResolvedValue({userId:null,error:new Response(null,{status})});expect((await call()).status).toBe(status);expect(f.auth).toHaveBeenCalledWith("boosted-accounts.attach");expect(f.creators).not.toHaveBeenCalled();expect(f.verify).not.toHaveBeenCalled();
});
it("remains disabled without explicit config",async()=>{swelloSwitch.enabled=false;expect((await call()).status).toBe(503);expect(f.creators).not.toHaveBeenCalled();});
it("records the actual admin and URL campaign; refuses forged admin identity",async()=>{expect((await call()).status).toBe(200);expect(f.verify.mock.calls[0][0]).toEqual({creatorUserId:"creator",remoteCreatorId:10,campaignId:"c1",adminUserId:"real-admin"});expect((await call({creatorUserId:"creator",remoteCreatorId:10,adminUserId:"forged"})).status).toBe(400);});
