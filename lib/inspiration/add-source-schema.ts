/**
 * The POST /api/campaigns/[id]/inspiration body schema and its rejected-input
 * message. Extracted out of `app/api/campaigns/[id]/inspiration/route.ts` — a
 * `route.ts` may only export HTTP verb handlers + segment config (Next's
 * generated `.next/dev/types` type-guard enforces this; see
 * `app/__tests__/page-module-export-surface.test.ts`) — so these live here
 * and are imported back into the route and
 * `lib/__tests__/inspiration-add-source-schema.test.ts` (which asserts the
 * REAL schema rather than a copy that could drift from it).
 */
import { z } from "zod";
import {
  canonicalCreatorUsername,
  isHandleShapedUsername,
} from "@/lib/inspiration/creator-identity";

/**
 * Rejected-input message for a "username" that is not a handle. Exported so
 * the route test asserts the same string the user sees.
 */
export const INVALID_INSPIRATION_HANDLE_ERROR =
  "Enter the creator's @handle only, not a URL, a display name, or a link";

/**
 * Exported so `lib/__tests__/inspiration-add-source-schema.test.ts` asserts
 * the REAL schema rather than a copy that could drift from it.
 */
export const addSourceSchema = z.object({
  // ─── This field is a PRODUCER of PublicCreator.username ──────────────────
  //
  // Whatever survives this schema is handed straight to
  // `resolvePublicCreatorIdentity`, which will `prisma.publicCreator.create`
  // it verbatim. Until 2026-07-27 the only checks were `min(1).max(60)` plus a
  // lowercase — so ANY string of 1–60 characters became a creator handle.
  // Production shows exactly what that produced (measured 2026-07-27, 11
  // IG/TikTok rows, every one `source: ADMIN`, every one with 0 videos):
  //
  //     INSTAGRAM  "https://www.instagram.com/reels/dysiwk2sotk/"
  //     TIKTOK     "loki | fitness and health"
  //     TIKTOK     "study hacks w mohammed"
  //     TIKTOK     "maria :)"        "dawn bro"      "ryan vee"
  //     TIKTOK     "edgar ceron"     "paige p"       "daniel mallari"
  //     TIKTOK     "nikoo cool arts" "loki | study tips"
  //
  // The pasted URL is 44 characters, so `max(60)` waved it through; it then
  // burned a billed Looter2 `/id` call on every rotation turn for a month,
  // answering "This account does not exist." each time.
  //
  // The fix is not a new regex — it is adopting the rules that already exist.
  // `canonicalCreatorUsername` + `isHandleShapedUsername`
  // (lib/inspiration/creator-identity.ts) are the SAME pair the connected-
  // account reconciler uses, folding on the SAME expression as the database's
  // case-insensitive unique index. One definition of "is this a handle",
  // applied at every producer — the structural approach PR #1124 took for
  // `ref:` placeholders rather than adding a second, drifting check.
  username: z
    .string()
    .min(1, "Username is required")
    .max(60)
    .transform((v) => canonicalCreatorUsername(v))
    .refine((v) => v.length > 0, { message: "Username is required" })
    .refine(isHandleShapedUsername, {
      message: INVALID_INSPIRATION_HANDLE_ERROR,
    }),
  platform: z.enum(["INSTAGRAM", "TIKTOK"]),
});
