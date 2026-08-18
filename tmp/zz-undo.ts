import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const n = await p.$executeRawUnsafe(`DELETE FROM "_prisma_migrations" WHERE migration_name='20260809120000_creator_reminders';`);
  console.log(`  removed ${n} bogus _prisma_migrations row(s)`);
  const v:any[] = await p.$queryRawUnsafe(`SELECT to_regclass('"CreatorReminder"') IS NOT NULL ok, (SELECT count(*)::int FROM "_prisma_migrations" WHERE migration_name='20260809120000_creator_reminders') rec;`);
  console.log("  table exists:", v[0].ok, "| recorded:", v[0].rec, "-> both should be false/0");
}
main().catch(e=>console.error("ERR",e.message.slice(0,200))).finally(()=>p.$disconnect());
