/**
 * POST /api/editor/requests/[id]/deliver — hand the finished cut back (Q12.4).
 *
 * Guarded on (id, status=CLAIMED, editorUserId=MINE, in-scope) as a
 * compare-and-set, so an editor can never deliver another editor's claim (403) or
 * a request that has moved on (409).
 *
 * Side effects, both inside the SAME transaction as the flip:
 *   - the editor's pay is RECORDED (spec Q13 — money is OFF; there is no payout
 *     call site anywhere in this feature), idempotently via a unique constraint;
 *   - and afterwards, best-effort, the CREATOR is notified. That creator-facing
 *     "your edit is done" notification did not previously exist anywhere in the
 *     repo — every EDITOR_* type was editor-directed and the ULTRA pool's submit
 *     path sent nothing at all.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireEditor } from "@/lib/editor/auth";
import {
  DELIVERY_CONTENT_TYPES,
  MAX_DELIVERY_BYTES,
  deliverEditRequest,
  isOwnedEditDeliveryPath,
} from "@/lib/editor/requests";
import { routeHandler } from "@/lib/api/json-boundary";
import { headObject } from "@/lib/storage";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.object({
  /** Storage path of the finished cut — never a signed URL (those expire). */
  assetPath: z.string().min(1).max(1024).optional(),
  assetPaths: z.array(z.string().min(1).max(1024)).min(1).max(20).optional(),
  note: z.string().max(4000).nullish(),
}).refine((value) => Boolean(value.assetPath) !== Boolean(value.assetPaths));

async function postHandler(req: Request, { params }: Params) {
  const { userId, brandId, error } = await requireEditor();
  if (error) return error;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Attach the finished video before marking this request delivered." },
      { status: 400 },
    );
  }

  const { id } = await params;
  const assetPaths = parsed.data.assetPaths ?? [parsed.data.assetPath!];
  if (new Set(assetPaths).size !== assetPaths.length) {
    return NextResponse.json({ error: "Each finished video must be a different file." }, { status: 400 });
  }

  // ── RE-VERIFY WHAT STORAGE ACTUALLY HOLDS, BEFORE THE ROW FLIPS. ────────
  // `assetPath` is a client claim even though this route minted it, and the PUT
  // it points at is the client's to make or skip. Without this, "delivered"
  // could mean an empty key: the row flips, the creator is notified their edit
  // is ready, and the file does not exist. The path shape is checked FIRST so a
  // hostile key never reaches a storage call at all, and again inside
  // `deliverEditRequest` — this is the friendly half, that one is authoritative.
  if (!assetPaths.every((path) => isOwnedEditDeliveryPath(path, id))) {
    return NextResponse.json(
      {
        error:
          "That file could not be verified. Re-upload the finished cut and try again.",
      },
      { status: 400 },
    );
  }
  const heads = await Promise.all(assetPaths.map((path) => headObject(path).catch(() => null)));
  if (heads.some((head) => !head)) {
    return NextResponse.json(
      {
        error:
          "We could not find the uploaded file. Re-upload the finished cut and try again.",
      },
      { status: 400 },
    );
  }
  if (heads.some((head) => {
    const storedType = (head?.contentType ?? "").toLowerCase().split(";")[0].trim();
    return storedType && !DELIVERY_CONTENT_TYPES.has(storedType);
  })) {
    return NextResponse.json(
      { error: "The delivered file is not a video. Re-export and try again." },
      { status: 415 },
    );
  }
  if (heads.some((head) => typeof head?.contentLength === "number" &&
    (head.contentLength <= 0 || head.contentLength > MAX_DELIVERY_BYTES))) {
    return NextResponse.json(
      { error: "The delivered file is empty or too large." },
      { status: 413 },
    );
  }

  const result = await deliverEditRequest(id, userId, brandId, {
    assetPaths,
    note: parsed.data.note ?? null,
  });
  if (!result.ok) {
    return NextResponse.json({ error: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true, editRequestId: result.editRequestId });
}

export const POST = routeHandler(
  "editor/requests/[id]/deliver POST",
  postHandler,
);
