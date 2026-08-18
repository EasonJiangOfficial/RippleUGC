import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`
    SELECT plan::text AS plan, "stripePriceId",
           count(*)::int n,
           count(*) FILTER (WHERE "stripeSubscriptionId" IS NOT NULL)::int with_sub
    FROM "User"
    WHERE plan IS NOT NULL AND plan::text <> 'FREE'
    GROUP BY plan, "stripePriceId" ORDER BY n DESC LIMIT 15;`);
  console.log("PRODUCTION: plan x stripePriceId distribution");
  for(const x of r) console.log(`  ${String(x.plan).padEnd(7)} price=${String(x.stripePriceId ?? 'NULL').padEnd(34)} users=${String(x.n).padStart(3)} withSub=${x.with_sub}`);
}
main().catch(e=>console.error("ERR",e.message.slice(0,150))).finally(()=>p.$disconnect());
