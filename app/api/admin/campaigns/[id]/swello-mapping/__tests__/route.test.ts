import { beforeEach, afterEach, expect, it, vi } from "vitest";
const f=vi.hoisted(()=>({auth:vi.fn(),verify:vi.fn(),creators:vi.fn(),adopt:vi.fn()}));
vi.mock("@/lib/swello/legacy-account-adoption",async importOriginal=>({...await importOriginal<object>(),reconcileSwelloLegacyAccounts:f.adopt}));
vi.mock("@/lib/admin-auth",()=>({requireAdmin:f.auth}));
vi.mock("@/lib/swello/client",()=>({SwelloClient:class {creators=f.creators;}}));
vi.mock("@/lib/swello/account-mapping",async importOriginal=>({...await importOriginal<object>(),verifySwelloCreatorMapping:f.verify}));
import { POST } from "../route";
const call=(body:unknown={creatorUserId:"creator",remoteCreatorId:10})=>POST(new Request("http://localhost/api/admin/campaigns/c1/swello-mapping",{method:"POST",body:JSON.stringify(body)}),{params:Promise.resolve({id:"c1"})});
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("SWELLO_ACCOUNT_SYNC_ENABLED","true");vi.stubEnv("SWELLO_API_KEY","synthetic-test-key");f.auth.mockResolvedValue({userId:"real-admin",error:null});f.creators.mockResolvedValue({data:{creators:[],unassigned_accounts:[]}});f.verify.mockResolvedValue({id:"m1",campaignId:"c1",remoteCreatorId:10});});
afterEach(()=>vi.unstubAllEnvs());
it.each([401,403])("denies %s before provider or database writes",async status=>{
 f.auth.mockResolvedValue({userId:null,error:new Response(null,{status})});expect((await call()).status).toBe(status);expect(f.auth).toHaveBeenCalledWith("boosted-accounts.attach");expect(f.creators).not.toHaveBeenCalled();expect(f.verify).not.toHaveBeenCalled();
});
it("remains disabled without explicit config",async()=>{vi.stubEnv("SWELLO_ACCOUNT_SYNC_ENABLED","false");expect((await call()).status).toBe(503);expect(f.creators).not.toHaveBeenCalled();});
it("records the actual admin and URL campaign; refuses forged admin identity",async()=>{expect((await call()).status).toBe(200);expect(f.verify.mock.calls[0][0]).toEqual({creatorUserId:"creator",remoteCreatorId:10,campaignId:"c1",adminUserId:"real-admin"});expect((await call({creatorUserId:"creator",remoteCreatorId:10,adminUserId:"forged"})).status).toBe(400);});
it.each([undefined,"preview","apply"])("adopts only explicitly selected IDs with mode %s, never creates a creator mapping",async adoptionMode=>{
 const accounts=[{connectedAccountId:"a",remoteAccountId:470,platform:"INSTAGRAM"}];
 f.adopt.mockResolvedValue({dryRun:adoptionMode!=="apply",accounts:[]});
 expect((await call({creatorUserId:"creator",remoteCreatorId:19,accounts,...(adoptionMode?{adoptionMode}:{})})).status).toBe(200);
 expect(f.verify).not.toHaveBeenCalled();
 expect(f.adopt.mock.calls[0][0]).toEqual({creatorUserId:"creator",remoteCreatorId:19,campaignId:"c1",accounts});
 expect(f.adopt.mock.calls[0][2]).toEqual({apply:adoptionMode==="apply"});
});
