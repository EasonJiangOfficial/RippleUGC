/**
 * Create LOCAL sign-in accounts for testing V2.
 *
 * Local database only — refuses any non-localhost DATABASE_URL, because
 * `.env.local` in this repo normally points at PRODUCTION.
 *
 * This does NOT read or copy anything from production. It creates fresh local
 * rows, so a real email listed here gives you a local account with the same
 * address and none of that account's real data.
 *
 * Idempotent: upserts on email, so re-running refreshes plan/credits and never
 * duplicates a row. Existing passwords are left alone unless RESET=1.
 *
 * Run:
 *   node --env-file=.env.local --import tsx scripts/seed-local-logins.mts
 *
 * Options (env):
 *   ADD=a@b.com:MAX,c@d.com:PRO   extra accounts, plan optional (default MAX)
 *   PASSWORD=xyz                  password for created accounts (default ripple123)
 *   RESET=1                       also reset the password on accounts that exist
 */
import { PrismaClient, type Plan } from "@prisma/client";
import bcrypt from "bcryptjs";
import { getOrCreatePlatformOrg } from "../lib/platform-org";
import { EDITOR_TEAM_ROLE } from "../lib/editor/session";

const db = new PrismaClient();
const url = process.env.DATABASE_URL ?? "";
if (!/localhost|127\.0\.0\.1/.test(url)) {
  console.error("REFUSING: DATABASE_URL is not local:", url.slice(0, 40));
  process.exit(1);
}

const PASSWORD = process.env.PASSWORD ?? "ripple123";
const RESET = process.env.RESET === "1";
const hash = await bcrypt.hash(PASSWORD, 10);

type Spec = {
  email: string;
  name: string;
  plan: Plan;
  admin?: boolean;
  /**
   * Mint an `EDITOR` seat in the Ripple platform org — the SAME seat
   * `ensurePlatformEditorSeat` (lib/editor/provisioning.ts) mints on approval.
   *
   * ⚠️ THE SEAT IS THE WHOLE OF EDITOR IDENTITY. `sessionIsEditor`
   * (lib/editor/session.ts), the middleware confinement (middleware.ts) and
   * `requireEditor` (lib/editor/auth.ts) all read `BrandTeamMember.role`, and
   * nothing else. An account named "Ed the Editor" with no seat is not an
   * editor — it is a plain creator, and this seed shipped exactly that.
   *
   * Owner, 2026-08-27, logged into this account: shown "Choose your plan" with
   * Lite/Pro/Max and "You have posted all 5 of your free videos" — *"these
   * plans are for creators"*. That was the whole chain, and every hop was the
   * app working as designed on a NON-editor:
   *   /editor  → middleware finds no editor seat → redirect /dashboard
   *   /dashboard → a shell-FULL creator route, so `AppLayout` mounts `TrialGate`
   *   TrialGate → /api/user/plan says `needsDecision` (the FREE-plan wall,
   *               `needsFreePlanUpgrade` — NOT the 5-post trial; this account
   *               has no trial and has posted nothing)
   *             → router.replace("/pricing/decide")
   *
   * ⛔ `isCreatorEnabled` IS DELIBERATELY NOT SET. That flag lifts the
   * middleware confinement so a dual-account editor also gets the creator
   * surfaces — which would put this FREE account back on a creator page and
   * back behind the very wall this fixes. A seed editor is a PURE editor.
   */
  editorSeat?: boolean;
};

// ULTRA is absent on purpose: the owner has ruled that tier must not exist.
// FREE is still here only because it still exists in the schema today; it goes
// when the "no free plan" migration lands.
const BASE: Spec[] = [
  { email: "free@ripple.local", name: "Free Creator", plan: "FREE" },
  { email: "lite@ripple.local", name: "Lite Creator", plan: "LITE" },
  { email: "pro@ripple.local", name: "Pro Creator", plan: "PRO" },
  { email: "max@ripple.local", name: "Max Creator", plan: "MAX" },
  { email: "admin@ripple.local", name: "Admin", plan: "ADMIN", admin: true },
  { email: "editor@ripple.local", name: "Ed the Editor", plan: "FREE", editorSeat: true },
];

const extra: Spec[] = (process.env.ADD ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .map((entry) => {
    const [email, plan] = entry.split(":");
    return {
      email: email!.trim(),
      name: email!.split("@")[0]!,
      plan: ((plan ?? "MAX").trim().toUpperCase() as Plan),
      admin: (plan ?? "").trim().toUpperCase() === "ADMIN",
    };
  });

const rows: Array<{
  email: string;
  plan: string;
  credits: string;
  seat: string;
  state: string;
}> = [];

for (const a of [...BASE, ...extra]) {
  const existing = await db.user.findUnique({
    where: { email: a.email },
    select: { id: true, passwordHash: true },
  });

  const user = await db.user.upsert({
    where: { email: a.email },
    update: {
      plan: a.plan,
      emailVerified: true,
      onboardingCompleted: true,
      ...(a.admin ? { adminRole: "ADMIN" as const } : {}),
      // Only touch an existing password when explicitly asked, so a re-run
      // never silently changes a password you already rely on.
      ...(RESET || !existing?.passwordHash ? { passwordHash: hash } : {}),
    },
    create: {
      email: a.email,
      name: a.name,
      passwordHash: hash,
      plan: a.plan,
      emailVerified: true,
      onboardingCompleted: true,
      adminRole: a.admin ? "ADMIN" : "USER",
    },
    select: { id: true, email: true, plan: true },
  });

  if (a.editorSeat) {
    const platformOrg = await getOrCreatePlatformOrg(db);
    await db.brandTeamMember.upsert({
      where: { brandId_userId: { brandId: platformOrg.id, userId: user.id } },
      create: { brandId: platformOrg.id, userId: user.id, role: EDITOR_TEAM_ROLE },
      update: { role: EDITOR_TEAM_ROLE },
    });
  }

  let credits = "";
  if (a.plan === "PRO" || a.plan === "MAX") {
    const grant = a.plan === "MAX" ? 500 : 250;
    await db.creditAccount.upsert({
      where: { userId: user.id },
      update: { balanceCredits: grant },
      create: {
        userId: user.id,
        balanceCredits: grant,
        lifetimeGrantedCredits: grant,
      },
    });
    credits = String(grant);
  }

  rows.push({
    email: user.email,
    plan: String(user.plan),
    credits,
    seat: a.editorSeat ? "EDITOR" : "",
    state: existing ? "updated" : "created",
  });
}

console.table(rows);
console.log(`\nPassword for created accounts: ${PASSWORD}`);
if (!RESET) {
  console.log("Accounts that already had a password kept it (RESET=1 to change).");
}

await db.$disconnect();
