/**
 * Diagnose whether a user can log in + reach the admin route.
 *   npx dotenv -e <env> -- npx tsx scripts/check-katie-login.ts
 */
import { prisma } from "@/lib/prisma";

async function main() {
  const email = "katiechen2004@gmail.com";
  const u = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      email: true,
      name: true,
      adminRole: true,
      role: true,
      plan: true,
      emailVerified: true,
      passwordHash: true,
      trialEndsAt: true,
      createdAt: true,
    },
  });
  if (!u) {
    console.log(`NO USER with email ${email}`);
    return;
  }
  console.log({
    id: u.id,
    email: u.email,
    name: u.name,
    adminRole: u.adminRole, // must be ADMIN for the admin route
    role: u.role,
    plan: u.plan,
    emailVerified: u.emailVerified, // must be true for credentials login
    passwordHash: u.passwordHash ? `SET (${u.passwordHash.length} chars)` : "NULL — cannot log in with a password",
    trialEndsAt: u.trialEndsAt,
    createdAt: u.createdAt,
  });
  console.log("\nLOGIN DIAGNOSIS:");
  console.log("  credentials login possible:", Boolean(u.passwordHash) && u.emailVerified);
  console.log("  admin route reachable:", u.adminRole === "ADMIN");
}

void main().then(() => process.exit(0)).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
