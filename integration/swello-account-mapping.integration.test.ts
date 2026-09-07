import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeTestPrisma } from "./db";
vi.mock("@/lib/prisma", async()=>({prisma:(await import("./db")).makeTestPrisma()}));
import { verifySwelloCreatorMapping, syncVerifiedSwelloAccounts } from "@/lib/swello/account-mapping";
import { prisma as appDb } from "@/lib/prisma";
const db=makeTestPrisma();
const uid="swello-test-creator", admin="swello-test-admin", cid="swello-test-campaign";
const remote=()=>({data:{creators:[{id:987654,name:"not-an-identity",status:"active",accounts:[{id:987655,username:"sample",platform:"instagram" as const,schedulable:true,unschedulable_reason:null,facebook_linked:true}]}],unassigned_accounts:[]}});
const verify=()=>verifySwelloCreatorMapping({remoteCreatorId:987654,creatorUserId:uid,campaignId:cid,adminUserId:admin},remote());
async function clear(){await db.swelloAccountMapping.deleteMany();await db.swelloCreatorMapping.deleteMany();await db.adminAccountConnection.deleteMany({where:{creatorUserId:uid}});await db.connectedAccount.deleteMany({where:{userId:uid}});await db.campaign.deleteMany({where:{id:cid}});await db.user.deleteMany({where:{id:{in:[uid,admin]}}});}
beforeAll(async()=>{await db.$connect();});
beforeEach(async()=>{await clear();await db.user.createMany({data:[{id:uid,email:"swello-creator@example.invalid",role:"CREATOR"},{id:admin,email:"swello-admin@example.invalid",role:"BRAND",adminRole:"ADMIN",plan:"ADMIN"}]});await db.campaign.create({data:{id:cid,userId:uid,name:"Swello test",fulfilment:"BOOSTED"}});});
afterAll(async()=>{await clear();await Promise.all([db.$disconnect(),appDb.$disconnect()]);});
describe("Swello verified account mapping on real Postgres",()=>{
 it("imports once under concurrent sync, then replay updates the same identity",async()=>{
  await verify();const results=await Promise.allSettled([syncVerifiedSwelloAccounts(remote()),syncVerifiedSwelloAccounts(remote())]);
  expect(results.some(r=>r.status==="fulfilled")).toBe(true);
  await syncVerifiedSwelloAccounts(remote());
  expect(await db.connectedAccount.count({where:{userId:uid}})).toBe(1);expect(await db.swelloAccountMapping.count()).toBe(1);expect(await db.adminAccountConnection.count({where:{creatorUserId:uid}})).toBe(1);
 });
 it("preserves normal rail and denies two partner handles in the same platform slot",async()=>{
  await verify();await db.connectedAccount.create({data:{userId:uid,campaignId:cid,platform:"INSTAGRAM",platformUserId:"normal",username:"normal",provider:"POST_FOR_ME",accessToken:"test"}});
  await syncVerifiedSwelloAccounts(remote());const second=remote();second.data.creators[0].accounts[0].id=987656;
  expect((await syncVerifiedSwelloAccounts(second)).counts).toEqual({slot_taken:1});expect(await db.connectedAccount.count({where:{userId:uid}})).toBe(2);
 });
 it("keeps rename identity but never revives a local disconnect or deletion",async()=>{
  await verify();await syncVerifiedSwelloAccounts(remote());let row=await db.swelloAccountMapping.findUniqueOrThrow({where:{remoteAccountId:987655}});
  const renamed=remote();renamed.data.creators[0].accounts[0].username="newname";await syncVerifiedSwelloAccounts(renamed);
  expect((await db.connectedAccount.findUniqueOrThrow({where:{id:row.connectedAccountId!}})).username).toBe("newname");
  await db.connectedAccount.update({where:{id:row.connectedAccountId!},data:{disconnectedAt:new Date()}});expect((await syncVerifiedSwelloAccounts(remote())).counts).toEqual({disconnected:1});
  await db.connectedAccount.delete({where:{id:row.connectedAccountId!}});row=await db.swelloAccountMapping.findUniqueOrThrow({where:{id:row.id}});expect(row.connectedAccountId).toBeNull();expect((await syncVerifiedSwelloAccounts(remote())).counts).toEqual({disconnected:1});expect(await db.connectedAccount.count({where:{userId:uid}})).toBe(0);
 });
 it("never imports after campaign ownership changes or archival",async()=>{
  await verify();await db.campaign.update({where:{id:cid},data:{archivedAt:new Date()}});expect((await syncVerifiedSwelloAccounts(remote())).counts).toEqual({campaign_unavailable:1});
  await db.campaign.update({where:{id:cid},data:{archivedAt:null,userId:admin}});expect((await syncVerifiedSwelloAccounts(remote())).counts).toEqual({campaign_unavailable:1});expect(await db.connectedAccount.count({where:{userId:uid}})).toBe(0);
 });
 it("rolls back account creation if the attribution write fails",async()=>{
  await verify();await db.$executeRawUnsafe(`CREATE FUNCTION swello_test_reject_attribution() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test rollback'; END $$`);
  await db.$executeRawUnsafe(`CREATE TRIGGER swello_test_reject_attribution BEFORE INSERT ON "AdminAccountConnection" FOR EACH ROW EXECUTE FUNCTION swello_test_reject_attribution()`);
  try {await expect(syncVerifiedSwelloAccounts(remote())).rejects.toThrow();expect(await db.connectedAccount.count({where:{userId:uid}})).toBe(0);expect(await db.swelloAccountMapping.count()).toBe(0);}
  finally {await db.$executeRawUnsafe('DROP TRIGGER swello_test_reject_attribution ON "AdminAccountConnection"');await db.$executeRawUnsafe('DROP FUNCTION swello_test_reject_attribution()');}
 });
});
