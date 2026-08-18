import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`
    SELECT count(*) FILTER (WHERE "stripeSubscriptionId" IS NOT NULL)::int with_sub,
           count(*) FILTER (WHERE "stripeCustomerId" IS NOT NULL)::int with_cust,
           count(*) FILTER (WHERE plan::text IN ('PRO','MAX'))::int on_paid_tier,
           count(*) FILTER (WHERE plan::text IN ('PRO','MAX') AND "stripeSubscriptionId" IS NULL)::int paid_tier_no_sub
    FROM "User";`);
  console.log(JSON.stringify(r[0],null,1));
}
main().catch(e=>console.error("ERR",e.message.slice(0,140))).finally(()=>p.$disconnect());
