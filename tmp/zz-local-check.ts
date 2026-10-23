import { PrismaClient } from "@prisma/client";
const p = new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`SELECT current_database() db, inet_server_port() port,
    (SELECT count(*) FROM information_schema.tables WHERE table_schema='public') tables;`);
  console.log("connected:", JSON.stringify(r[0],(_,v)=>typeof v==="bigint"?v.toString():v));
  for (const t of ['User','BrandMembership','ConnectedAccount','PlatformPost','Campaign']) {
    try { const c:any[] = await p.$queryRawUnsafe(`SELECT count(*)::int n FROM "${t}"`); console.log(`  ${t.padEnd(20)} ${c[0].n}`); }
    catch(e:any){ console.log(`  ${t.padEnd(20)} -- ${e.message.split("\n")[0].slice(0,60)}`); }
  }
}
main().catch(e=>console.error("ERR",e.message)).finally(()=>p.$disconnect());
