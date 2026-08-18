import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`SELECT count(*) FILTER (WHERE "discordUserId" IS NOT NULL)::int linked FROM "User";`);
  console.log("  users with a linked Discord account:", r[0].linked);
  const c:any[] = await p.$queryRawUnsafe(`SELECT count(*)::int n FROM "CreatorReminder";`);
  console.log("  reminders created so far:", c[0].n);
}
main().catch(e=>console.error("  ERR",e.message.slice(0,120))).finally(()=>p.$disconnect());
