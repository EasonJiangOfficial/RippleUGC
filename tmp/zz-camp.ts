import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`
    WITH paying AS (SELECT id FROM "User" WHERE plan::text IN ('PRO','MAX') AND "stripeSubscriptionId" IS NOT NULL),
    per AS (SELECT u.id uid, count(c.id)::int n FROM paying u LEFT JOIN "Campaign" c ON c."userId"=u.id GROUP BY 1)
    SELECT n campaigns, count(*)::int users FROM per GROUP BY 1 ORDER BY 1;`);
  console.log("campaigns per paying customer:");
  let tot=0, users=0;
  for(const x of r){ console.log(`   ${String(x.campaigns).padStart(2)} campaigns  ->  ${x.users} users   ($${x.campaigns*25}/mo each)`); tot+=x.campaigns*x.users; users+=x.users; }
  console.log(`   TOTAL campaigns across ${users} paying users: ${tot}  ->  $${tot*25}/mo in campaign fees alone`);
  const act:any[] = await p.$queryRawUnsafe(`
    WITH paying AS (SELECT id FROM "User" WHERE plan::text IN ('PRO','MAX') AND "stripeSubscriptionId" IS NOT NULL)
    SELECT count(*)::int active_campaigns FROM "Campaign" c JOIN paying u ON u.id=c."userId"
    WHERE EXISTS (SELECT 1 FROM "ScheduledPost" s WHERE s."campaignId"=c.id AND s."createdAt" > now() - interval '30 days');`);
  console.log("\nACTIVE campaigns (posted in last 30d):", act[0].active_campaigns, `-> $${act[0].active_campaigns*25}/mo if you only pay for active ones`);
}
main().catch(e=>console.error("ERR",e.message.slice(0,160))).finally(()=>p.$disconnect());
