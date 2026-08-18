import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`
    SELECT count(*)::int total,
           count(*) FILTER (WHERE "disconnectedAt" IS NULL)::int live
    FROM "ConnectedAccount" WHERE platform::text='FACEBOOK';`);
  console.log("FACEBOOK connected accounts:", JSON.stringify(r[0]));
  const s:any[] = await p.$queryRawUnsafe(`
    SELECT username, "platformAccountId" FROM "ConnectedAccount"
    WHERE platform::text='FACEBOOK' AND "disconnectedAt" IS NULL LIMIT 5;`);
  for(const x of s) console.log(`   @${x.username}  platformAccountId=${String(x.platformAccountId).slice(0,20)}`);
}
main().catch(e=>console.error("ERR",e.message.slice(0,140))).finally(()=>p.$disconnect());
