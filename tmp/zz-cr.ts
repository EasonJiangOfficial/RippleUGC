import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  for (const t of ["CreditAccount","CreditLedgerEntry"]) {
    const ex:any[] = await p.$queryRawUnsafe(`SELECT to_regclass('"${t}"') IS NOT NULL ok;`);
    console.log(`  ${t.padEnd(20)} ${ex[0].ok ? "EXISTS" : "NOT IN PRODUCTION"}`);
  }
}
main().catch(e=>console.error("ERR",e.message.slice(0,120))).finally(()=>p.$disconnect());
