import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const s:any[] = await p.$queryRawUnsafe(`
    SELECT count(*)::int live,
      count(*) FILTER (WHERE "fbPageId" IS NOT NULL)::int with_page,
      count(*) FILTER (WHERE "fbPageId" IS NULL)::int no_page,
      count(*) FILTER (WHERE "pageAccessToken" IS NOT NULL)::int with_page_token
    FROM "ConnectedAccount" WHERE platform::text='FACEBOOK' AND "disconnectedAt" IS NULL;`);
  console.log("FACEBOOK live accounts:", JSON.stringify(s[0]));
  const r:any[] = await p.$queryRawUnsafe(`
    SELECT username, "fbPageName", ("fbPageId" IS NOT NULL) has_page
    FROM "ConnectedAccount" WHERE platform::text='FACEBOOK' AND "disconnectedAt" IS NULL LIMIT 6;`);
  for(const x of r) console.log(`   @${String(x.username).slice(0,18).padEnd(19)} page="${String(x.fbPageName ?? '—').slice(0,24)}"  hasPageId=${x.has_page}`);
}
main().catch(e=>console.error("ERR",e.message.slice(0,180))).finally(()=>p.$disconnect());
