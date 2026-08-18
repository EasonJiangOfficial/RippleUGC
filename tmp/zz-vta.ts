import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  for (const t of ["VaTrendAlert","EngagementSession","EngagementAction"]) {
    const ex:any[] = await p.$queryRawUnsafe(`SELECT to_regclass('"${t}"') IS NOT NULL ok;`);
    if(!ex[0].ok){ console.log(`  ${t.padEnd(18)} NOT in production`); continue; }
    const c:any[] = await p.$queryRawUnsafe(`SELECT count(*)::int n FROM "${t}";`);
    console.log(`  ${t.padEnd(18)} rows = ${c[0].n}`);
  }
}
main().catch(e=>console.error("ERR",e.message.slice(0,140))).finally(()=>p.$disconnect());
