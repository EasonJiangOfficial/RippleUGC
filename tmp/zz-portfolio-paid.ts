import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`
    SELECT
      count(*)::int total,
      count(*) FILTER (WHERE "paidAt" IS NOT NULL)::int really_charged,
      count(*) FILTER (WHERE "paidAt" IS NULL AND "stripePaymentIntentId" IS NOT NULL)::int already_auto_refunded,
      count(*) FILTER (WHERE status::text = 'PAID')::int status_paid,
      count(*) FILTER (WHERE status::text = 'LIVE_TRIAL')::int live_trial,
      count(*) FILTER (WHERE status::text = 'TAKEN_DOWN')::int taken_down
    FROM "Portfolio";`);
  console.log("PRODUCTION Portfolio state:");
  console.log(" ", JSON.stringify(r[0],(_,v)=>typeof v==="bigint"?v.toString():v));
  const rows:any[] = await p.$queryRawUnsafe(`
    SELECT email, slug, "paidAt", status::text AS status
    FROM "Portfolio" WHERE "paidAt" IS NOT NULL ORDER BY "paidAt" LIMIT 20;`);
  console.log("\nrows that REALLY paid (refund candidates):", rows.length);
  for(const x of rows) console.log(`   ${String(x.paidAt).slice(0,10)}  ${x.status.padEnd(11)} ${x.slug ?? ''}`);
}
main().catch(e=>console.error("ERR",e.message.slice(0,160))).finally(()=>p.$disconnect());
