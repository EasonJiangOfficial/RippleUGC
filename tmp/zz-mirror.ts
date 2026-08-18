import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`
    SELECT count(*)::int total,
           count(*) FILTER (WHERE "mirroredVideoKey" IS NOT NULL)::int mirrored,
           count(*) FILTER (WHERE "videoMirrorAttemptedAt" IS NOT NULL AND "mirroredVideoKey" IS NULL)::int attempted_failed,
           count(*) FILTER (WHERE "videoMirrorAttemptedAt" IS NULL)::int never_attempted
    FROM "TrendVideo";`);
  console.log("PRODUCTION TrendVideo mirror health:", JSON.stringify(r[0]));
  const recent:any[] = await p.$queryRawUnsafe(`
    SELECT count(*)::int attempts_7d,
           count(*) FILTER (WHERE "mirroredVideoKey" IS NOT NULL)::int ok_7d
    FROM "TrendVideo" WHERE "videoMirrorAttemptedAt" > now() - interval '7 days';`);
  console.log("last 7 days:", JSON.stringify(recent[0]));
}
main().catch(e=>console.error("ERR",e.message.slice(0,160))).finally(()=>p.$disconnect());
