/**
 * POST /api/videos/multipart/complete — the creator-facing mount point.
 *
 * The handler itself lives in ./handler.ts because the assigned EDITOR needs
 * the same upload, and middleware.ts confines an editor session to
 * /editor + /api/editor. The editor's mount point is
 * app/api/editor/videos/... — SAME handler, one extra `requireEditor()` gate.
 * Splitting the file (rather than duplicating the logic, or widening the
 * creator allowlist in lib/creator/api-prefixes.ts) keeps ONE implementation of
 * the caps, the rate-limit bucket and the signature binding.
 */
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";
import { multipartCompleteHandler } from "./handler";

export const POST = withJsonErrorBoundary("videos/multipart/complete POST", multipartCompleteHandler);
