import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const e:any[] = await p.$queryRawUnsafe(`SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='Plan' ORDER BY e.enumsortorder;`);
  console.log("PRODUCTION Plan enum:", e.map(x=>x.enumlabel).join(" | "));
  console.log("  LITE present?", e.some(x=>x.enumlabel==='LITE') ? "YES" : "NO  <-- BLOCKER");
  const c:any[] = await p.$queryRawUnsafe(`SELECT plan::text plan, count(*)::int n FROM "User" WHERE "stripeSubscriptionId" IS NOT NULL GROUP BY 1 ORDER BY 2 DESC;`);
  console.log("\nPAYING users by plan (who would migrate):");
  let tot=0; for(const x of c){ console.log(`  ${x.plan.padEnd(6)} ${x.n}`); tot+=x.n; }
  console.log(`  TOTAL  ${tot}`);
}
main().catch(e=>console.error("ERR",e.message.slice(0,150))).finally(()=>p.$disconnect());
