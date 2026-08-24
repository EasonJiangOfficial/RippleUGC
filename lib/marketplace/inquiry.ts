/**
 * Creator Marketplace — inquiry submission + creator inbox (server-only).
 *
 * The marketplace's only PUBLIC write surface: a logged-out visitor sends a
 * creator a message through their public portfolio. Abuse controls live in the
 * route (rate limit + honeypot); this module owns persistence, ownership, and
 * the privacy rules:
 *   - the submitter IP is stored ONLY as an HMAC (sourceIpHash), never raw,
 *     never returned;
 *   - the public submit path never echoes the message back;
 *   - the inbox + status mutations are scoped to the session creatorId (no IDOR);
 *   - a creator is notified (in-app + email side-channel) WITHOUT the raw body.
 */
import { createHmac } from "crypto";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notification-service";
import { resolveCreatorIdBySlug } from "./slug";
import type { CreatorInquiryDTO, InquiryStatus } from "./types";

/** Public-form input (honeypot handled at the route, not here). */
export const inquiryInputSchema = z.object({
  fromName: z.string().trim().min(1, "Name is required").max(120),
  fromEmail: z.string().trim().email("Enter a valid email").max(254),
  fromBrand: z.string().trim().max(160).optional(),
  message: z
    .string()
    .trim()
    .min(10, "Tell the creator a bit more")
    .max(4000, "Message is too long"),
});
export type InquiryInput = z.infer<typeof inquiryInputSchema>;

/** HMAC a value (IP / email) for abuse keys + sourceIpHash. Keyed on
 *  NEXTAUTH_SECRET so the stored hash isn't reversible from the DB alone. */
export function hmac(value: string): string {
  const key = process.env.NEXTAUTH_SECRET ?? "marketplace-inquiry-fallback";
  return createHmac("sha256", key).update(value).digest("hex");
}

export type SubmitResult =
  | { ok: true; id: string }
  | { ok: false; status: number; error: string };

/**
 * Persist an inquiry sent through a creator's public portfolio. Resolves the
 * target from the slug (User.marketplaceSlug first, then listed Portfolio.slug),
 * never a client id. Stores the IP only as an HMAC, and best-effort notifies
 * the creator without leaking the message body. Requires a non-deleted
 * Portfolio row because CreatorInquiry.portfolioId is required.
 */
export async function submitInquiry(
  slug: string,
  input: InquiryInput,
  ip: string,
): Promise<SubmitResult> {
  const creatorId = await resolveCreatorIdBySlug(slug);
  if (!creatorId) {
    return { ok: false, status: 404, error: "Creator not found." };
  }

  const portfolio = await prisma.portfolio.findFirst({
    where: { userId: creatorId, status: { not: "DELETED" } },
    orderBy: [{ marketplaceListed: "desc" }, { createdAt: "desc" }],
    select: { id: true, userId: true },
  });
  if (!portfolio || !portfolio.userId) {
    return { ok: false, status: 404, error: "Creator not found." };
  }

  const created = await prisma.creatorInquiry.create({
    data: {
      creatorId: portfolio.userId,
      portfolioId: portfolio.id,
      fromName: input.fromName,
      fromEmail: input.fromEmail,
      fromBrand: input.fromBrand ?? null,
      message: input.message,
      sourceIpHash: hmac(ip),
      status: "NEW",
    },
    select: { id: true },
  });

  // Best-effort notify — title/body carry the sender NAME only, never the
  // message body (which can be arbitrary / abusive).
  void createNotification({
    userId: portfolio.userId,
    type: "MARKETPLACE_INQUIRY",
    title: "New inquiry from a brand",
    body: `${input.fromName} reached out through your portfolio.`,
    linkUrl: "/dashboard/inbox",
  }).catch(() => {});

  return { ok: true, id: created.id };
}

const VALID_STATUSES: ReadonlySet<InquiryStatus> = new Set([
  "NEW",
  "READ",
  "ARCHIVED",
  "SPAM",
]);

export function isInquiryStatus(s: string): s is InquiryStatus {
  return VALID_STATUSES.has(s as InquiryStatus);
}

function toDTO(row: {
  id: string;
  fromName: string;
  fromEmail: string;
  fromBrand: string | null;
  message: string;
  status: string;
  createdAt: Date;
}): CreatorInquiryDTO {
  return {
    id: row.id,
    fromName: row.fromName,
    fromEmail: row.fromEmail,
    fromBrand: row.fromBrand,
    message: row.message,
    status: row.status as InquiryStatus,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The session creator's inbox. Optional status filter; newest first. ARCHIVED
 *  and SPAM are excluded unless explicitly requested. */
export async function listCreatorInquiries(
  creatorId: string,
  status?: InquiryStatus,
): Promise<CreatorInquiryDTO[]> {
  const rows = await prisma.creatorInquiry.findMany({
    where: {
      creatorId,
      ...(status ? { status } : { status: { in: ["NEW", "READ"] } }),
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      fromName: true,
      fromEmail: true,
      fromBrand: true,
      message: true,
      status: true,
      createdAt: true,
    },
    take: 200,
  });
  return rows.map(toDTO);
}

/** Count of NEW (unread) inquiries — for an inbox badge. */
export function countNewInquiries(creatorId: string): Promise<number> {
  return prisma.creatorInquiry.count({ where: { creatorId, status: "NEW" } });
}

/**
 * Update an inquiry's status. Ownership-scoped via updateMany({creatorId}) so a
 * creator can only ever touch their OWN inquiries (no IDOR). Returns false when
 * nothing matched (wrong owner or missing id).
 */
export async function updateInquiryStatus(
  creatorId: string,
  inquiryId: string,
  status: InquiryStatus,
): Promise<boolean> {
  const res = await prisma.creatorInquiry.updateMany({
    where: { id: inquiryId, creatorId },
    data: { status },
  });
  return res.count > 0;
}
