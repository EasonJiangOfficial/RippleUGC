/**
 * GET /api/creator/editors — transparent editor roster for the session creator.
 * Shows each org editor's pending queue + avg edit time. MONEY-FREE.
 */
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { isCreatorCapable } from "@/lib/creator/capability";
import { getCreatorEditorRoster } from "@/lib/editor/creator-roster";
import { resolveSendClipsAccess } from "@/lib/editor/editing-access";
import { parseWorkspacePeriod } from "@/lib/workspace/period";

export async function GET(req: Request) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Dual-account F2: creator-capable = classic CREATOR OR a BRAND owner/community
  // leader who opted into a creator account (isCreatorEnabled). MONEY-FREE roster,
  // scoped to the session creator's own id below. Dedicated VA / non-enabled BRAND
  // stays 403.
  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: { role: true, isCreatorEnabled: true, autoEditingEnabled: true },
  });
  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }
  if (!isCreatorCapable(user)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { since } = parseWorkspacePeriod(
    new URL(req.url).searchParams.get("period"),
  );

  const [roster, sendClips] = await Promise.all([
    getCreatorEditorRoster(userId!, { since }),
    resolveSendClipsAccess(userId!),
  ]);
  // `autoEditing` is a SIBLING key, not part of `sendClips`. `sendClips` is
  // `resolveSendClipsAccess`'s verbatim payload (lib/editor/editing-access.ts)
  // and stays that way; the creator's own on/off preference is a different
  // question from "may this creator hand off at all", and the two compose in
  // the client via `canSeeAutoEditingUi`.
  return NextResponse.json({
    ...roster,
    sendClips,
    autoEditing: { enabled: user.autoEditingEnabled },
  });
}
