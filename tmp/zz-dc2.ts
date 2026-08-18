import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const r:any[] = await p.$queryRawUnsafe(`SELECT count(*) FILTER (WHERE "discordUserId" IS NOT NULL)::int linked FROM "User";`);
  const c:any[] = await p.$queryRawUnsafe(`SELECT count(*)::int n FROM "CreatorReminder";`);
  const g:any[] = await p.$queryRawUnsafe(`SELECT count(*)::int mapped FROM "CreatorApprovalChannel";`);
  console.log("  linked Discord accounts:", r[0].linked);
  console.log("  reminders created:      ", c[0].n);
  console.log("  creator→channel maps:   ", g[0].mapped);
}
main().catch(e=>console.error("  ERR",e.message.slice(0,120))).finally(()=>p.$disconnect());
