/**
 * Best-effort Resend Segment sync for qualified Ultra waitlist applicants.
 *
 * Resend renamed "Audiences" → "Segments". Create an "Ultra Waitlist" segment
 * in the Resend dashboard and set RESEND_ULTRA_WAITLIST_SEGMENT_ID to its id
 * (seg_…). When unset, sync is skipped — the Postgres UltraWaitlist row remains
 * the durable source of truth either way.
 *
 * Never throws: a flaky Resend call must not fail POST /api/ultra-lead.
 */
import { Resend } from "resend";
import { normaliseEmail } from "@/lib/email/outbox";

let _resend: Resend | null = null;

function getResend(): Resend | null {
  const key = process.env.RESEND_API_KEY?.trim();
  if (!key) return null;
  if (!_resend) _resend = new Resend(key);
  return _resend;
}

/** Segment id for the Ultra waitlist (Resend dashboard → Segments). */
export function ultraWaitlistSegmentId(): string | null {
  const id = process.env.RESEND_ULTRA_WAITLIST_SEGMENT_ID?.trim();
  return id || null;
}

export interface SyncUltraWaitlistArgs {
  email: string;
  userId?: string | null;
}

export interface SyncUltraWaitlistResult {
  synced: boolean;
}

/**
 * Upsert a qualified applicant into the configured Resend waitlist segment.
 * Idempotent: re-applies add the contact to the segment if they already exist.
 */
export async function syncUltraWaitlistToResend(
  args: SyncUltraWaitlistArgs,
): Promise<SyncUltraWaitlistResult> {
  const resend = getResend();
  const segmentId = ultraWaitlistSegmentId();
  if (!resend) return { synced: false };
  if (!segmentId) {
    console.warn(
      "[resend-waitlist] RESEND_ULTRA_WAITLIST_SEGMENT_ID unset — skipping segment sync",
    );
    return { synced: false };
  }

  const email = normaliseEmail(args.email);
  if (!email) return { synced: false };

  try {
    const createRes = await resend.contacts.create({
      email,
      segments: [{ id: segmentId }],
      properties: {
        source: "ultra_apply",
        ...(args.userId ? { ripple_user_id: args.userId } : {}),
      },
    });

    if (!createRes.error) return { synced: true };

    const errText = JSON.stringify(createRes.error).toLowerCase();
    if (/already exists|duplicate|conflict|\b409\b/.test(errText)) {
      const addRes = await resend.contacts.segments.add({ email, segmentId });
      if (!addRes.error) return { synced: true };
      console.warn("[resend-waitlist] segment add failed:", addRes.error);
      return { synced: false };
    }

    console.warn("[resend-waitlist] contact create failed:", createRes.error);
    return { synced: false };
  } catch (err) {
    console.warn(
      "[resend-waitlist] sync error:",
      err instanceof Error ? err.message : String(err),
    );
    return { synced: false };
  }
}
