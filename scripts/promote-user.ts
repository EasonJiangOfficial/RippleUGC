/**
 * Promote a user to adminRole=ADMIN by email. Recovery script for when
 * someone (e.g. you, testing the gate) demotes themselves and can no
 * longer reach the admin dashboard UI.
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/promote-user.ts EMAIL [USER|ADMIN]
 *
 * Examples:
 *   # Promote your own account back to ADMIN
 *   npx dotenv -e .env.local -- npx tsx scripts/promote-user.ts easonjiangabc@gmail.com ADMIN
 *
 *   # Demote a user to plain USER
 *   npx dotenv -e .env.local -- npx tsx scripts/promote-user.ts test@example.com USER
 */
import { prisma } from "@/lib/prisma";

async function main(): Promise<void> {
  const email = process.argv[2]?.toLowerCase();
  const role = (process.argv[3] ?? "ADMIN").toUpperCase();

  if (!email) {
    console.error("Usage: promote-user.ts EMAIL [USER|ADMIN]");
    process.exit(1);
  }
  if (role !== "ADMIN" && role !== "USER") {
    console.error('Role must be "ADMIN" or "USER"');
    process.exit(1);
  }

  const existing = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, adminRole: true },
  });

  if (!existing) {
    console.error(`No user with email: ${email}`);
    process.exit(1);
  }

  if (existing.adminRole === role) {
    console.log(
      `[promote-user] no change — ${email} is already adminRole=${role}`,
    );
    return;
  }

  const updated = await prisma.user.update({
    where: { email },
    data: { adminRole: role },
    select: { id: true, email: true, adminRole: true },
  });

  console.log(`[promote-user] ✓ ${email}: ${existing.adminRole} → ${updated.adminRole}`);
  console.log("");
  console.log(
    "Sign out and sign back in on rippleugc.com to refresh your session JWT.",
  );
}

main()
  .catch((err: unknown) => {
    console.error("[promote-user] failed:", err);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
