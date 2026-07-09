/**
 * lib/notify-admins.ts — fan an in-app notification out to every platform admin.
 *
 * `createNotification` takes a SINGLE recipient `userId`, while `adminRecipients()`
 * (lib/admin-recipients.ts) returns EMAIL strings — mismatched shapes. This helper
 * bridges the gap for IN-APP admin notifications by querying `adminRole=ADMIN`
 * user ids directly and creating one notification per admin.
 *
 * Best-effort by construction (mirrors `createNotification`'s own contract): a
 * delivery hiccup for one admin must never throw or fail the caller's flow.
 */
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notification-service";

export interface AdminInAppNotification {
  /** Stable notification type slug (e.g. "VA_SHIFT_CHANGE_REQUEST"). */
  type: string;
  title: string;
  body: string;
  linkUrl?: string;
  dedupeKey?: string;
}

/**
 * Create the given in-app notification for every `adminRole=ADMIN` user.
 * Never throws — each recipient's failure is swallowed so one bad row can't
 * block the rest (or the caller).
 */
export async function notifyAdminsInApp(
  input: AdminInAppNotification,
): Promise<void> {
  let admins: { id: string }[] = [];
  try {
    admins = await prisma.user.findMany({
      where: { adminRole: "ADMIN" },
      select: { id: true },
    });
  } catch {
    return; // cannot resolve recipients → give up quietly (best-effort)
  }

  await Promise.all(
    admins.map((a) =>
      createNotification({
        userId: a.id,
        type: input.type,
        title: input.title,
        body: input.body,
        linkUrl: input.linkUrl,
        // Per-RECIPIENT dedupe key. Notification.dedupeKey is GLOBALLY @unique,
        // so a single shared key across the fan-out lets only the FIRST admin's
        // row insert — every other admin collides (P2002 → silent deduped
        // no-op) and is NEVER notified. Scoping the key to the admin id keeps
        // idempotency PER admin (a re-fire of the same event still no-ops for
        // each recipient) while reaching all of them.
        dedupeKey: input.dedupeKey ? `${input.dedupeKey}:${a.id}` : undefined,
      }).catch(() => null),
    ),
  );
}
