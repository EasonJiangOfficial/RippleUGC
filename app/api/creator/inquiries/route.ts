/**
 * GET /api/creator/inquiries — the session creator's marketplace inbox.
 *
 * requireSession-gated + creator-scoped (listCreatorInquiries filters by the
 * session userId). Optional ?status= filter (NEW|READ|ARCHIVED|SPAM); default
 * returns NEW + READ (active) only.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { listCreatorInquiries, isInquiryStatus } from "@/lib/marketplace/inquiry";

export async function GET(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  const raw = req.nextUrl.searchParams.get("status");
  const status = raw && isInquiryStatus(raw) ? raw : undefined;
  const inquiries = await listCreatorInquiries(userId!, status);
  return NextResponse.json({ inquiries });
}
