import { PrismaClient } from "@prisma/client";
const p=new PrismaClient();
async function main(){
  const t:any[] = await p.$queryRawUnsafe(`SELECT to_regclass('"MarketplaceEditor"') IS NOT NULL a, to_regclass('"EditorEarning"') IS NOT NULL b;`);
  console.log("MarketplaceEditor table:", t[0].a, "| EditorEarning table:", t[0].b);
  if (t[0].a) {
    const e:any[] = await p.$queryRawUnsafe(`SELECT count(*)::int n, count(*) FILTER (WHERE active) ::int live FROM "MarketplaceEditor";`);
    console.log("editors:", JSON.stringify(e[0]));
  }
}
main().catch(e=>console.error("ERR",e.message.slice(0,140))).finally(()=>p.$disconnect());
