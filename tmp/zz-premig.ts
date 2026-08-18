import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const c:any[] = await p.$queryRawUnsafe(`SELECT count(*)::int n FROM information_schema.columns WHERE table_name='User' AND column_name='hiddenMemberBlocks';`);
  console.log("  hiddenMemberBlocks already present?", c[0].n>0 ? "YES (nothing to do)" : "NO — needs the ALTER");
  const u:any[] = await p.$queryRawUnsafe(`SELECT count(*)::int n FROM "User";`);
  console.log("  User rows that will gain the default:", u[0].n);
  const m:any[] = await p.$queryRawUnsafe(`SELECT migration_name FROM "_prisma_migrations" ORDER BY finished_at DESC NULLS LAST LIMIT 3;`);
  console.log("  last applied migrations:", m.map(x=>x.migration_name).join(", "));
}
main().catch(e=>console.error("ERR",e.message.slice(0,200))).finally(()=>p.$disconnect());
