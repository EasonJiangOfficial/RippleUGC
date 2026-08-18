import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  for (const t of ["WarmupEntitlement","WarmupTask","VaWarmupTask","VaAssignment"]) {
    const ex:any[] = await p.$queryRawUnsafe(`SELECT to_regclass('"${t}"') IS NOT NULL ok;`);
    if(!ex[0].ok){ console.log(`  ${t.padEnd(20)} table NOT in production`); continue; }
    const c:any[] = await p.$queryRawUnsafe(`SELECT count(*)::int n FROM "${t}";`);
    console.log(`  ${t.padEnd(20)} rows = ${c[0].n}`);
  }
  const ent:any[] = await p.$queryRawUnsafe(`SELECT to_regclass('"WarmupEntitlement"') IS NOT NULL ok;`);
  if(ent[0].ok){
    const a:any[] = await p.$queryRawUnsafe<any[]>(`SELECT count(*)::int active FROM "WarmupEntitlement" WHERE "active" = true;`).catch(()=>[{active:"n/a"}]);
    console.log(`\n  ANYONE PAYING for the old warmup add-on right now? active entitlements = ${a[0].active}`);
  }
}
main().catch(e=>console.error("ERR",e.message.slice(0,200))).finally(()=>p.$disconnect());
