import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const t:any[] = await p.$queryRawUnsafe(`
    SELECT count(*)::int active_trials,
           count(*) FILTER (WHERE "stripeSubscriptionId" IS NULL)::int trial_no_sub
    FROM "User" WHERE "trialEndsAt" IS NOT NULL AND "trialEndsAt" > now();`);
  console.log("active trials:", JSON.stringify(t[0]));
  const tbl:any[] = await p.$queryRawUnsafe(`SELECT to_regclass('"CreditAccount"') IS NOT NULL ok;`);
  if(!tbl[0].ok){ console.log("CreditAccount table: NOT IN PRODUCTION (credits are V2-only) -> leak is not yet live"); return; }
  const c:any[] = await p.$queryRawUnsafe(`
    SELECT count(*)::int n, coalesce(max(balance),0)::int max_bal, coalesce(sum(balance),0)::int total
    FROM "CreditAccount";`);
  console.log("credit accounts:", JSON.stringify(c[0]));
}
main().catch(e=>console.error("ERR",e.message.slice(0,160))).finally(()=>p.$disconnect());
