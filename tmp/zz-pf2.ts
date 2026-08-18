import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`
    SELECT status::text st, count(*)::int n,
           count(*) FILTER (WHERE "paidAt" IS NOT NULL)::int paid,
           count(*) FILTER (WHERE "stripeCheckoutSessionId" IS NOT NULL)::int sess,
           count(*) FILTER (WHERE "stripePaymentIntentId" IS NOT NULL)::int pi
    FROM "Portfolio" GROUP BY 1 ORDER BY 2 DESC;`);
  console.log("PRODUCTION Portfolio by status:");
  for(const x of r) console.log(`  ${x.st.padEnd(12)} n=${x.n}  paidAt=${x.paid}  checkoutSession=${x.sess}  paymentIntent=${x.pi}`);
  const t:any[] = await p.$queryRawUnsafe(`SELECT count(*)::int n FROM "Portfolio" WHERE "paidAt" IS NOT NULL OR "stripePaymentIntentId" IS NOT NULL;`);
  console.log(`\nANY row that ever touched Stripe money: ${t[0].n}`);
}
main().catch(e=>console.error("ERR",e.message.slice(0,140))).finally(()=>p.$disconnect());
