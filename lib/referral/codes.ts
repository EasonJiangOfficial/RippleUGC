/**
 * Creator referral codes — generation, lookup, and link building.
 */
import { prisma } from "@/lib/prisma";
import { slugifyName } from "@/lib/marketplace/slug";
import { appUrl } from "@/lib/email/app-url";
import type { CreatorReferralCode } from "@prisma/client";
import { ensureReferrerStripePromotionCode } from "@/lib/referral/stripe-promotion-code";

async function isReferralCodeTaken(
  code: string,
  exceptUserId?: string,
): Promise<boolean> {
  const existing = await prisma.creatorReferralCode.findUnique({
    where: { code },
    select: { userId: true },
  });
  return existing != null && existing.userId !== exceptUserId;
}

/** Normalize a referral code for lookup (lowercase, trimmed). */
export function normalizeReferralCode(code: string): string {
  return code.trim().toLowerCase();
}

/**
 * Derive the slug root for a referral code from user profile fields.
 * Pure — used by generateReferralCode and unit tests.
 */
export function deriveReferralCodeBase(input: {
  marketplaceSlug: string | null;
  name: string | null;
  email: string;
}): string {
  const fromSlug = input.marketplaceSlug?.trim().toLowerCase();
  if (fromSlug) return fromSlug;

  const fromName = input.name?.trim();
  if (fromName) return slugifyName(fromName);

  const localPart = input.email.split("@")[0]?.trim();
  if (localPart) return slugifyName(localPart);

  return `ref-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Generate a unique lowercase referral code for a creator.
 * Prefers marketplaceSlug, then name, then email local-part, then random.
 */
export async function generateReferralCode(userId: string): Promise<string> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { marketplaceSlug: true, name: true, email: true },
  });
  if (!user) throw new Error("User not found");

  const root = slugifyName(deriveReferralCodeBase(user));
  if (!(await isReferralCodeTaken(root, userId))) return root;

  for (let n = 2; n <= 99; n++) {
    const candidate = `${root}-${n}`;
    if (!(await isReferralCodeTaken(candidate, userId))) return candidate;
  }

  for (let i = 0; i < 10; i++) {
    const candidate = `${root}-${Math.random().toString(36).slice(2, 7)}`;
    if (!(await isReferralCodeTaken(candidate, userId))) return candidate;
  }

  throw new Error("Could not generate a unique referral code");
}

async function provisionStripePromotionCode(
  codeRow: CreatorReferralCode,
): Promise<CreatorReferralCode> {
  const promoId = await ensureReferrerStripePromotionCode(codeRow);
  if (!promoId || codeRow.stripePromotionCodeId === promoId) {
    return codeRow;
  }
  return {
    ...codeRow,
    stripePromotionCodeId: promoId,
  };
}

/** Return existing code or create one for the creator. */
export async function ensureOrCreateReferralCode(
  userId: string,
): Promise<CreatorReferralCode | null> {
  const existing = await prisma.creatorReferralCode.findUnique({
    where: { userId },
  });
  if (existing) {
    if (existing.stripePromotionCodeId) return existing;
    return provisionStripePromotionCode(existing);
  }

  const code = await generateReferralCode(userId);
  try {
    const created = await prisma.creatorReferralCode.create({
      data: { userId, code },
    });
    return provisionStripePromotionCode(created);
  } catch {
    const raced = await prisma.creatorReferralCode.findUnique({
      where: { userId },
    });
    if (!raced) return null;
    if (raced.stripePromotionCodeId) return raced;
    return provisionStripePromotionCode(raced);
  }
}

/**
 * Build a shareable referral link.
 *
 * ⚠️ THIS MUST POINT AT `/api/referral/track`, THE ONLY THING THAT SETS THE
 * ATTRIBUTION COOKIE. It used to return `${base}/?ref=<code>` — the marketing
 * homepage with a query param that NOTHING reads. There is no middleware rule
 * for `ref`, no handler on `/`, and `setReferralCookie` has exactly one caller
 * (app/api/referral/track/route.ts). So every shared link recorded no CLICKED
 * attribution, set no `ripple_ref` cookie, and left
 * `readReferralCodeFromRequest` in the register route returning null: the
 * referral program looked wired end to end and attributed nobody.
 *
 * The track route validates the code, rate-limits, records the click, sets the
 * cookie, and then redirects to /register (anonymous) or /pricing (signed in)
 * with `?ref=` preserved — which is the landing behaviour this link needs.
 */
export function buildReferralLink(code: string, baseUrl?: string): string {
  const base = (baseUrl ?? appUrl()).replace(/\/+$/, "");
  const normalized = normalizeReferralCode(code);
  return `${base}/api/referral/track?ref=${encodeURIComponent(normalized)}`;
}

/** Resolve a referral code to its owner row, or null when unknown. */
export async function resolveReferralCode(
  code: string,
): Promise<Pick<CreatorReferralCode, "id" | "userId" | "code"> | null> {
  const normalized = normalizeReferralCode(code);
  if (!normalized) return null;

  return prisma.creatorReferralCode.findUnique({
    where: { code: normalized },
    select: { id: true, userId: true, code: true },
  });
}
