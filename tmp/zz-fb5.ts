import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`
    SELECT "providerAccountId" IS NOT NULL pfm, count(*)::int n,
           min("createdAt")::text first, max("createdAt")::text last
    FROM "ConnectedAccount" WHERE platform::text='FACEBOOK' AND "disconnectedAt" IS NULL
    GROUP BY 1;`);
  console.log("FACEBOOK accounts by provider linkage:");
  for(const x of r) console.log(`  providerAccountId set=${x.pfm}  n=${x.n}  created ${x.first.slice(0,10)} .. ${x.last.slice(0,10)}`);
  const s:any[] = await p.$queryRawUnsafe(`
    SELECT count(*)::int posted FROM "PostTarget" t
    JOIN "ConnectedAccount" a ON a.id=t."connectedAccountId"
    WHERE a.platform::text='FACEBOOK' AND t.status::text='PUBLISHED';`);
  console.log(`\n  PostTargets ever PUBLISHED to a Facebook account: ${s[0].posted}`);
  const v:any[] = await p.$queryRawUnsafe(`
    SELECT count(*)::int rows, coalesce(sum("viewCount"),0)::int views
    FROM "PlatformPost" pp JOIN "ConnectedAccount" a ON a.id=pp."connectedAccountId"
    WHERE a.platform::text='FACEBOOK';`);
  console.log(`  PlatformPost rows on FB accounts: ${v[0].rows}, total views: ${v[0].views}`);
}
main().catch(e=>console.error("ERR",e.message.slice(0,200))).finally(()=>p.$disconnect());
