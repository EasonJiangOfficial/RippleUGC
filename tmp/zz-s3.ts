import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`SELECT "mediaUrl" FROM "PlatformPost" WHERE "mediaUrl" IS NOT NULL AND "mediaUrl" LIKE '%s3%' LIMIT 3;`);
  if(!r.length){ const v:any[] = await p.$queryRawUnsafe(`SELECT url FROM "Video" WHERE url IS NOT NULL LIMIT 3;`); r.push(...v.map((x:any)=>({mediaUrl:x.url}))); }
  for(const x of r) console.log("  sample:", String(x.mediaUrl).slice(0,110));
}
main().catch(e=>console.error("ERR",e.message.slice(0,120))).finally(()=>p.$disconnect());
