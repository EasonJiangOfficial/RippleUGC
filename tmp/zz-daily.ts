import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`
    WITH paying AS (SELECT id, plan::text plan FROM "User" WHERE plan::text IN ('PRO','MAX') AND "stripeSubscriptionId" IS NOT NULL),
    daily AS (
      SELECT s."userId" uid, u.plan, date_trunc('day', s."scheduledAt") d, count(*)::int n
      FROM "ScheduledPost" s JOIN paying u ON u.id=s."userId"
      WHERE s."scheduledAt" > now() - interval '90 days'
      GROUP BY 1,2,3
    ),
    peak AS (SELECT uid, plan, max(n) peak_day, round(avg(n),1) avg_day FROM daily GROUP BY 1,2)
    SELECT plan, count(*)::int users, max(peak_day) fleet_peak,
           round(avg(peak_day),1) avg_of_peaks, round(avg(avg_day),1) avg_day,
           count(*) FILTER (WHERE peak_day > 50)::int over_50,
           count(*) FILTER (WHERE peak_day > 40)::int over_40,
           count(*) FILTER (WHERE peak_day > 70)::int over_70
    FROM peak GROUP BY 1 ORDER BY 1;`);
  console.log("PEAK single-day posting per paying user (last 90 days):");
  for(const x of r) console.log(`  ${x.plan.padEnd(4)} users=${String(x.users).padStart(2)}  fleet peak=${String(x.fleet_peak).padStart(3)}  avg peak=${String(x.avg_of_peaks).padStart(5)}  avg day=${String(x.avg_day).padStart(4)}  |  >40:${x.over_40}  >50:${x.over_50}  >70:${x.over_70}`);
  const top:any[] = await p.$queryRawUnsafe(`
    WITH paying AS (SELECT id, plan::text plan FROM "User" WHERE plan::text IN ('PRO','MAX') AND "stripeSubscriptionId" IS NOT NULL),
    daily AS (SELECT s."userId" uid, u.plan, date_trunc('day', s."scheduledAt") d, count(*)::int n
      FROM "ScheduledPost" s JOIN paying u ON u.id=s."userId" WHERE s."scheduledAt" > now() - interval '90 days' GROUP BY 1,2,3)
    SELECT plan, max(n) peak FROM daily GROUP BY 1,uid ORDER BY 2 DESC LIMIT 8;`);
  console.log("\nTop 8 heaviest single days:");
  for(const x of top) console.log(`  ${x.plan}  ${x.peak} posts in one day`);
}
main().catch(e=>console.error("ERR",e.message.slice(0,160))).finally(()=>p.$disconnect());
