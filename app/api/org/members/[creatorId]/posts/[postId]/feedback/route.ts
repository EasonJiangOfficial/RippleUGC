/**
 * POST /api/org/members/[creatorId]/posts/[postId]/feedback?orgKind=brand|community
 *   Body { body: string (trimmed, 1..2000), clientKey: string (8..64) }.
 *   201 { feedback, discord: { status, error? } } on a new row; 200 with the
 *   stored row on a replayed clientKey (no second notification or send).
 *
 * Gate: lib/org/post-detail.ts. Write path: lib/org/post-feedback.ts.
 * 400 bad input, 401 no session, 403 gate, 404 post outside the org's lens,
 * 409 a clientKey reused on a different post. A Discord failure never fails
 * the request. Under "View as" the middleware 403s this POST.
 */
import { NextRequest, NextResponse } from "next/server";
import { findPostInLens, requireOrgMemberGate } from "@/lib/org/post-detail";
import { createPostFeedback, parseFeedbackInput } from "@/lib/org/post-feedback";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ creatorId: string; postId: string }> },
) {
  const { creatorId, postId } = await params;
  const gated = await requireOrgMemberGate(req, creatorId);
  if (gated.error) return gated.error;

  const input = parseFeedbackInput(await req.json().catch(() => null));
  if (input.error !== null) {
    return NextResponse.json({ error: input.error }, { status: 400 });
  }

  const post = await findPostInLens(gated.gate, creatorId, postId);
  if (!post) {
    return NextResponse.json({ error: "Post not found" }, { status: 404 });
  }

  const result = await createPostFeedback({
    gate: gated.gate,
    creatorId,
    post,
    body: input.body,
    clientKey: input.clientKey,
  });
  if (result.kind === "conflict") {
    return NextResponse.json(
      { error: "clientKey was already used for other feedback" },
      { status: 409 },
    );
  }
  return NextResponse.json(
    { feedback: result.feedback, discord: result.discord },
    { status: result.kind === "created" ? 201 : 200 },
  );
}
