import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`
    SELECT max("mirroredVideoAt") AS last_success,
           count(*) FILTER (WHERE "mirroredVideoAt" > now() - interval '7 days')::int ok_7d,
           count(*) FILTER (WHERE "mirroredVideoAt" > now() - interval '30 days')::int ok_30d,
           count(*) FILTER (WHERE "mirroredVideoKey" IS NOT NULL)::int mirrored_total
    FROM "TrendVideo";`);
  console.log("REAL liveness signal (mirroredVideoAt, not the FAILURE column):");
  console.log(" ", JSON.stringify(r[0],(_,v)=>typeof v==="bigint"?v.toString():v));
}
main().catch(e=>console.error("ERR",e.message.slice(0,140))).finally(()=>p.$disconnect());
