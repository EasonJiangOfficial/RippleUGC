import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
const p = new PrismaClient();
const hash = await bcrypt.hash("TestPassword123!", 10);
const admin = await p.user.upsert({
  where: { email: "redesign-admin@local.test" },
  update: { passwordHash: hash, adminRole: "ADMIN", emailVerified: true, onboardingCompleted: true },
  create: {
    email: "redesign-admin@local.test",
    name: "Redesign Admin",
    passwordHash: hash,
    adminRole: "ADMIN",
    role: "CREATOR",
    emailVerified: true,
    onboardingCompleted: true,
    plan: "MAX",
  },
});
console.log("admin", admin.id, admin.email, admin.adminRole);
// Give the org / staff accounts a known password so the shoot can sign in.
for (const email of ["ej-org@local.test", "org@local.test", "ej-editor@local.test", "va@local.test", "editor@local.test", "owner@local.test"]) {
  const u = await p.user.findUnique({ where: { email } });
  if (!u) { console.log("MISSING", email); continue; }
  await p.user.update({ where: { email }, data: { passwordHash: hash, emailVerified: true } });
  console.log("pw set", email, u.role);
}
await p.$disconnect();
