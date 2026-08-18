import fs from "node:fs";
import { PrismaClient } from "@prisma/client";
import { encode } from "next-auth/jwt";

const envText = fs.readFileSync(process.env.ENV_FILE, "utf8");
const get = (k) => {
  const m = envText.match(new RegExp(`^${k}\\s*=\\s*"?([^"\\n]*)"?`, "m"));
  return m ? m[1] : null;
};
process.env.DATABASE_URL = get("DATABASE_URL");
const secret = get("NEXTAUTH_SECRET");

const prisma = new PrismaClient();
const user = await prisma.user.findFirst({
  where: { email: "easonjiang.business@gmail.com" },
  select: { id: true, email: true, name: true, role: true },
});
console.log("USER", JSON.stringify(user));

const token = await encode({
  token: { sub: user.id, id: user.id, email: user.email, name: user.name, role: user.role },
  secret,
});
fs.writeFileSync(process.env.OUT, token);
console.log("TOKEN written, length", token.length);
await prisma.$disconnect();
