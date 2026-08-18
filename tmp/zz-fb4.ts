import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
function clean(s:any){ const t=(s??"").toString().trim(); return t||null; }
function buildUrl(a:any){
  const id = clean(a.fbPageId) ?? clean(a.platformUserId);
  if (id) return `https://www.facebook.com/${encodeURIComponent(id)}`;
  const h0 = clean(a.username); if(!h0) return null;
  const h = h0.startsWith("@") ? h0.slice(1) : h0;
  return /^[A-Za-z0-9.]+$/.test(h) ? `https://www.facebook.com/${h}` : null;
}
async function main(){
  const rows:any[] = await p.$queryRawUnsafe(`
    SELECT username, "fbPageId", "platformUserId"
    FROM "ConnectedAccount" WHERE platform::text='FACEBOOK' AND "disconnectedAt" IS NULL;`);
  let ok=0, viaId=0, viaHandle=0, none=0;
  const bad:string[]=[];
  for(const a of rows){
    const u = buildUrl(a);
    if(!u){ none++; bad.push(String(a.username)); continue; }
    ok++;
    if (clean(a.fbPageId) ?? clean(a.platformUserId)) viaId++; else viaHandle++;
  }
  console.log(`FACEBOOK live accounts: ${rows.length}`);
  console.log(`  crawlable by Apify: ${ok}   (via id: ${viaId}, via handle: ${viaHandle})`);
  console.log(`  NOT crawlable:      ${none}`);
  if(bad.length) console.log(`  unusable usernames: ${bad.slice(0,8).join(", ")}`);
  const withPU:any[] = await p.$queryRawUnsafe(`
    SELECT count(*) FILTER (WHERE "platformUserId" IS NOT NULL)::int has_pu FROM "ConnectedAccount"
    WHERE platform::text='FACEBOOK' AND "disconnectedAt" IS NULL;`);
  console.log(`  have platformUserId: ${withPU[0].has_pu}`);
}
main().catch(e=>console.error("ERR",e.message.slice(0,200))).finally(()=>p.$disconnect());
