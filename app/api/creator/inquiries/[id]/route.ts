/**
 * PATCH /api/creator/inquiries/[id] — update one inquiry's status
 * (READ / ARCHIVED / SPAM / NEW).
 *
 * requireSession-gated; updateInquiryStatus scopes the write to the session
 * creatorId (updateMany where {id, creatorId}), so a creator can only ever
 * touch their own inquiries — 404 when nothing matches (no IDOR).
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { updateInquiryStatus, isInquiryStatus } from "@/lib/marketplace/inquiry";

type Params = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const { id } = await params;
  let body: { status?: unknown };
  try {
    body = (await req.json()) as { status?: unknown };
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (typeof body.status !== "string" || !isInquiryStatus(body.status)) {
    return NextResponse.json({ error: "Invalid status." }, { status: 400 });
  }

  const ok = await updateInquiryStatus(userId!, id, body.status);
  if (!ok) {
    return NextResponse.json({ error: "Inquiry not found." }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
