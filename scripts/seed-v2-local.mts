/** Minimal local seed so the V2 UI has something to render. Local DB only. */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
const p = new PrismaClient();
const url = process.env.DATABASE_URL ?? "";
if (!url.includes("localhost") && !url.includes("127.0.0.1")) {
  console.error("REFUSING: DATABASE_URL is not local:", url.slice(0, 40));
  process.exit(1);
}
const email = "owner@ripple.local";
const user = await p.user.upsert({
  where: { email },
  update: {},
  create: {
    email,
    name: "Eason (local)",
    passwordHash: await bcrypt.hash("ripple123", 10),
    emailVerified: true,
    onboardingCompleted: true,
    adminRole: "ADMIN",
  },
  select: { id: true, email: true, plan: true },
});
console.log("user:", JSON.stringify(user));
await p.$disconnect();
