/**
 * Shared upload-size cap for help-feedback screenshots. Extracted out of
 * `app/api/help/screenshot/route.ts` — a `route.ts` may only export HTTP verb
 * handlers + segment config (Next's generated `.next/dev/types` type-guard
 * enforces this; see `app/__tests__/page-module-export-surface.test.ts`) — so
 * it lives here and is imported back into both the screenshot route (which
 * mints the presigned upload URL) and the feedback route (which re-verifies
 * the uploaded object's size before trusting the client-supplied path).
 *
 * Task #131: the feedback route never had a SERVER-side size cap — only the
 * client (`components/help/FeedbackForm.tsx`) checked
 * `file.size > 5 * 1024 * 1024` before upload, which is exactly the
 * "constrained only a client that chose to be honest" gap that ticket closed.
 * 5 MB matches that existing, already-communicated UI limit ("Attach
 * screenshot (max 5MB)") rather than inventing a new number.
 */
export const MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024;
