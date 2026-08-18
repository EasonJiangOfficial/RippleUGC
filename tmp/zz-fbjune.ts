import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`
    SELECT date_trunc('month', pp."postedAt")::date m,
           count(*)::int posts,
           count(*) FILTER (WHERE pp."viewCount" > 0)::int with_views,
           coalesce(round(avg(NULLIF(pp."viewCount",0))),0)::int avg_views
    FROM "PlatformPost" pp
    JOIN "ConnectedAccount" a ON a.id = pp."connectedAccountId"
    WHERE a.platform::text='FACEBOOK' AND pp."postedAt" > now() - interval '8 months'
    GROUP BY 1 ORDER BY 1;`);
  console.log("FACEBOOK posts by month (Meta killed impression metrics 15 Jun 2026):");
  for(const x of r){
    const pct = x.posts ? Math.round(100*x.with_views/x.posts) : 0;
    console.log(`  ${String(x.m).slice(0,7)}  posts=${String(x.posts).padStart(4)}  with views=${String(x.with_views).padStart(4)} (${String(pct).padStart(3)}%)  avg=${x.avg_views}`);
  }
}
main().catch(e=>console.error("ERR",e.message.slice(0,160))).finally(()=>p.$disconnect());
