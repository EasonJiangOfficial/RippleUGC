import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
const n=(x:any)=>Number(x);
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`
    WITH paying AS (
      SELECT id, plan::text plan FROM "User"
      WHERE plan::text IN ('PRO','MAX') AND "stripeSubscriptionId" IS NOT NULL
    ),
    camp AS (
      SELECT c."userId" uid, count(*)::int n FROM "Campaign" c
      JOIN paying u ON u.id=c."userId" GROUP BY 1
    ),
    posts30 AS (
      SELECT sp."userId" uid, count(*)::int n FROM "ScheduledPost" sp
      JOIN paying u ON u.id=sp."userId"
      WHERE sp."createdAt" > now() - interval '30 days' GROUP BY 1
    )
    SELECT
      (SELECT count(*)::int FROM paying) paying_users,
      (SELECT coalesce(sum(n),0)::int FROM camp) total_campaigns,
      (SELECT round(avg(n),2) FROM camp) avg_campaigns,
      (SELECT max(n) FROM camp) max_campaigns,
      (SELECT coalesce(sum(n),0)::int FROM posts30) posts_30d,
      (SELECT round(avg(n),2) FROM posts30) avg_posts_30d,
      (SELECT max(n) FROM posts30) max_posts_30d;`);
  console.log(JSON.stringify(r[0],(k,v)=>typeof v==="bigint"?v.toString():v,1));
  const all:any[] = await p.$queryRawUnsafe(`
    SELECT count(*)::int all_campaigns,
           count(*) FILTER (WHERE "createdAt" > now() - interval '30 days')::int new_30d
    FROM "Campaign";`);
  console.log("all campaigns:", JSON.stringify(all[0]));
  const sp:any[] = await p.$queryRawUnsafe(`
    SELECT count(*)::int total, count(*) FILTER (WHERE "createdAt" > now() - interval '30 days')::int last30
    FROM "ScheduledPost";`);
  console.log("scheduled posts:", JSON.stringify(sp[0]));
}
main().catch(e=>console.error("ERR",e.message.slice(0,160))).finally(()=>p.$disconnect());
