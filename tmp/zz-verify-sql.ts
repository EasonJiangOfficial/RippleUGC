
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
const J=(o:any)=>JSON.stringify(o,(_,v)=>typeof v==="bigint"?v.toString():v,2);
const SP='cmpw0zxnz0005mn1189c8nir7', CA='cmpwakzm000qjjy04f95wixct';
async function main(){
  const sp:any[] = await prisma.$queryRawUnsafe(`
    SELECT id, status::text, "scheduledAt", "userId"
    FROM "ScheduledPost" WHERE id = $1;`, SP);
  console.log("=== ScheduledPost ==="); console.log(sp.length? J(sp[0]) : "!! NOT FOUND");

  const ca:any[] = await prisma.$queryRawUnsafe(`
    SELECT id, platform::text, username, "userId", "campaignId"
    FROM "ConnectedAccount" WHERE id = $1;`, CA);
  console.log("\n=== ConnectedAccount ==="); console.log(ca.length? J(ca[0]) : "!! NOT FOUND");

  const dup:any[] = await prisma.$queryRawUnsafe(`
    SELECT id, status::text, "createdAt" FROM "PostTarget"
    WHERE "scheduledPostId"=$1 AND "connectedAccountId"=$2;`, SP, CA);
  console.log("\n=== EXISTING PostTarget for this pair? (unique constraint) ===");
  console.log(dup.length ? "!! ALREADY EXISTS -> the INSERT will VIOLATE the unique constraint\n"+J(dup) : "none — insert would succeed");

  const sib:any[] = await prisma.$queryRawUnsafe(`
    SELECT pt.id, pt.status::text, ca.platform::text AS platform, ca.username
    FROM "PostTarget" pt JOIN "ConnectedAccount" ca ON ca.id=pt."connectedAccountId"
    WHERE pt."scheduledPostId"=$1;`, SP);
  console.log("\n=== targets ALREADY on this post ==="); console.log(J(sib));

  const en:any[] = await prisma.$queryRawUnsafe(`
    SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid
    WHERE t.typname='LogLevel' ORDER BY e.enumsortorder;`);
  console.log("\n=== LogLevel enum values ==="); console.log(en.map((r:any)=>r.enumlabel).join(", "));

  const cols:any[] = await prisma.$queryRawUnsafe(`
    SELECT column_name, is_nullable, column_default
    FROM information_schema.columns WHERE table_name='PostLog' ORDER BY ordinal_position;`);
  console.log("\n=== PostLog columns (does it need more than id/spId/level/message/createdAt?) ===");
  console.log(cols.map((c:any)=>`${c.column_name}${c.is_nullable==='NO'&&!c.column_default?' *REQUIRED*':''}`).join(", "));
}
main().catch(e=>{console.error("ERR",e.message);process.exit(1)}).finally(()=>prisma.$disconnect());
