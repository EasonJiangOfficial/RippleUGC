import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const cols:any[] = await p.$queryRawUnsafe(`
    SELECT column_name FROM information_schema.columns
    WHERE table_name='ConnectedAccount' AND column_name ~* 'account|page|external|platform|handle|username'
    ORDER BY 1;`);
  console.log("id-ish columns:", cols.map(c=>c.column_name).join(", "));
  const s:any[] = await p.$queryRawUnsafe(`
    SELECT username, "accountId" FROM "ConnectedAccount"
    WHERE platform::text='FACEBOOK' AND "disconnectedAt" IS NULL LIMIT 5;`);
  for(const x of s) console.log(`   @${x.username}   accountId=${String(x.accountId).slice(0,22)}`);
}
main().catch(e=>console.error("ERR",e.message.slice(0,200))).finally(()=>p.$disconnect());
