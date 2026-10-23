/**
 * Admin view of an editor's ACCOUNT (not their work), and the admin password
 * reset, for the editor profile sheet.
 *
 * ⛔ PASSWORDS ARE ONE-WAY. `User.passwordHash` is a bcrypt hash; nothing here
 * (or anywhere) can show the current password, and nothing may store one
 * reversibly to make that possible. The admin gets "set / not set", and a
 * reset that hands back a NEW temporary password exactly once.
 */
import bcrypt from "bcryptjs";
import { randomInt } from "crypto";
import { prisma } from "@/lib/prisma";
import { generateTeamPassword } from "@/lib/team/provision";
import { sendPasswordResetEmail } from "@/lib/notifications";
import { isResetLocked } from "@/lib/auth/reset-code-policy";
import type { EditorAccountDetails } from "@/lib/admin/person-report-types";

/** Same bcrypt cost as register, reset-password and change-password. */
const BCRYPT_COST = 12;

export async function readEditorAccount(userId: string): Promise<EditorAccountDetails | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true, name: true, email: true, emailVerified: true, role: true, adminRole: true,
      adminCapabilities: true, createdAt: true, passwordHash: true, sessionsValidFrom: true,
      passwordResetExpiry: true, passwordResetLockedUntil: true, discordUserId: true,
      discordLinkedAt: true, editorCountry: true, editorLocale: true,
      accounts: { select: { provider: true } },
      editorProfile: { select: { status: true, active: true, globalScope: true, approvedAt: true, appliedAt: true, grantedAt: true, onboardingCompletedAt: true } },
      editorPayoutAccount: { select: { payoutMethod: true, paypalEmailMasked: true, usPerson: true } },
      editorTaxForms: { where: { supersededAt: null }, orderBy: { createdAt: "desc" }, take: 1, select: { formType: true, status: true } },
      trustedDevices: { orderBy: { lastSeenAt: "desc" }, select: { lastSeenAt: true } },
    },
  });
  if (!user) return null;
  const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
  const now = Date.now();
  const profile = user.editorProfile;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerified,
    accountRole: user.role,
    adminRole: user.adminRole,
    adminGrantCount: user.adminCapabilities.length,
    createdAt: user.createdAt.toISOString(),
    passwordSet: Boolean(user.passwordHash),
    signInProviders: [...new Set(user.accounts.map((a) => a.provider))].sort(),
    lastSignInAt: iso(user.trustedDevices[0]?.lastSeenAt),
    trustedDeviceCount: user.trustedDevices.length,
    sessionsRevokedAt: iso(user.sessionsValidFrom),
    resetCodePending: Boolean(user.passwordResetExpiry && user.passwordResetExpiry.getTime() > now),
    resetLockedUntil: isResetLocked(user.passwordResetLockedUntil) ? iso(user.passwordResetLockedUntil) : null,
    discord: user.discordUserId ? { userId: user.discordUserId, linkedAt: iso(user.discordLinkedAt) } : null,
    country: user.editorCountry,
    locale: user.editorLocale,
    editor: profile ? {
      status: profile.status,
      state: !profile.active ? "revoked" : profile.approvedAt ? "active" : "pending",
      globalScope: profile.globalScope,
      approvedAt: iso(profile.approvedAt),
      appliedAt: iso(profile.appliedAt),
      grantedAt: iso(profile.grantedAt),
      onboardingCompletedAt: iso(profile.onboardingCompletedAt),
    } : null,
    payout: user.editorPayoutAccount ? {
      method: user.editorPayoutAccount.payoutMethod,
      emailMasked: user.editorPayoutAccount.paypalEmailMasked,
      usPerson: user.editorPayoutAccount.usPerson,
    } : null,
    taxForm: user.editorTaxForms[0] ?? null,
  };
}

export type ResetRefusal = { ok: false; status: 404 | 409; message: string };

/** Only a plain editor account may be reset from here: never an admin or a scoped admin. */
async function loadResettableEditor(userId: string) {
  const target = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, emailVerified: true, adminRole: true, adminCapabilities: true, passwordResetLockedUntil: true, editorProfile: { select: { id: true } } },
  });
  if (!target) return { ok: false, status: 404, message: "User not found." } as ResetRefusal;
  if (!target.editorProfile) return { ok: false, status: 409, message: "This account is not an editor." } as ResetRefusal;
  if (target.adminRole !== "USER" || target.adminCapabilities.length > 0) {
    return { ok: false, status: 409, message: "Admin accounts cannot be reset from an editor profile." } as ResetRefusal;
  }
  return { ok: true as const, target };
}

/**
 * Set a fresh random password, hashed with the login's bcrypt, and sign the
 * editor out everywhere. The plaintext is RETURNED to the caller exactly once
 * and exists nowhere else: not in the DB, not in a log.
 */
export async function resetEditorPassword(userId: string): Promise<{ ok: true; temporaryPassword: string } | ResetRefusal> {
  const loaded = await loadResettableEditor(userId);
  if (!loaded.ok) return loaded;
  const temporaryPassword = generateTeamPassword();
  const passwordHash = await bcrypt.hash(temporaryPassword, BCRYPT_COST);
  // Same revocation the self-serve reset uses: this app is stateless JWT, so
  // `sessionsValidFrom` is what kills every existing session, and TrustedDevice
  // rows are the standing 2FA bypass that must go with them.
  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: { passwordHash, sessionsValidFrom: new Date(), passwordResetCode: null, passwordResetExpiry: null },
    }),
    prisma.trustedDevice.deleteMany({ where: { userId } }),
  ]);
  return { ok: true, temporaryPassword };
}

/**
 * Email the editor the SAME 6-digit reset code /forgot-password sends, so they
 * choose their own password. Mirrors app/api/auth/forgot-password/route.ts:
 * dedicated passwordReset* columns, 15 minutes, and the attempt lockout is honoured.
 */
export async function emailEditorResetCode(userId: string): Promise<{ ok: true; email: string } | ResetRefusal> {
  const loaded = await loadResettableEditor(userId);
  if (!loaded.ok) return loaded;
  const { target } = loaded;
  if (!target.emailVerified) return { ok: false, status: 409, message: "The editor's email is not verified, so a reset code cannot be sent." };
  if (isResetLocked(target.passwordResetLockedUntil)) return { ok: false, status: 409, message: "Password reset is locked after too many wrong codes. Use a temporary password instead." };
  const code = randomInt(100000, 1000000).toString();
  await prisma.user.update({
    where: { id: userId },
    data: {
      passwordResetCode: code,
      passwordResetExpiry: new Date(Date.now() + 15 * 60 * 1000),
      // An ELAPSED lockout refills the budget, exactly as forgot-password does.
      ...(target.passwordResetLockedUntil ? { passwordResetAttempts: 0, passwordResetLockedUntil: null } : {}),
    },
  });
  await sendPasswordResetEmail(target.email, code);
  return { ok: true, email: target.email };
}
