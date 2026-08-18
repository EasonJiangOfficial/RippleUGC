
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();
const J=(o:any)=>JSON.stringify(o,(_,v)=>typeof v==="bigint"?v.toString():v);
async function main(){
  const who:any[] = await prisma.$queryRawUnsafe(`
    SELECT current_user AS conn_role, session_user, current_database() AS db,
           (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser,
           (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypasses_rls;`);
  console.log("=== WHO DOES THE APP CONNECT AS ===");
  console.log(J(who[0]));

  const own:any[] = await prisma.$queryRawUnsafe(`
    SELECT count(*) FILTER (WHERE tableowner = current_user) AS owned_by_me,
           count(*) AS total_public_tables
    FROM pg_tables WHERE schemaname='public';`);
  console.log("\n=== TABLE OWNERSHIP (owners BYPASS rls unless FORCE is set) ===");
  console.log(J(own[0]));

  const rls:any[] = await prisma.$queryRawUnsafe(`
    SELECT count(*) FILTER (WHERE c.relrowsecurity) AS rls_enabled,
           count(*) FILTER (WHERE c.relforcerowsecurity) AS rls_forced,
           count(*) AS total
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind='r';`);
  console.log("\n=== CURRENT RLS STATE ===");
  console.log(J(rls[0]));

  const pол:any[] = await prisma.$queryRawUnsafe(`SELECT count(*) AS policies FROM pg_policies WHERE schemaname='public';`);
  console.log("policies defined:", J(pол[0]));
}
main().catch(e=>{console.error("ERR",e.message);process.exit(1)}).finally(()=>prisma.$disconnect());
