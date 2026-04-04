/**
 * PATCH /api/accounts/[id]/auto-warmup — toggle autoWarmup on a connected account
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

const schema = z.object({
  autoWarmup: z.boolean(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { userId, error } = await requireSession();
    if (error) return error;

    const { id } = await params;
    const body = await req.json();
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }

    // Verify account belongs to user
    const account = await prisma.connectedAccount.findFirst({
      where: { id, userId: userId! },
      select: { id: true, browserCookies: true },
    });

    if (!account) {
      return NextResponse.json({ error: "Account not found" }, { status: 404 });
    }

    // Can only enable autoWarmup if cookies are linked
    if (parsed.data.autoWarmup && !account.browserCookies) {
      return NextResponse.json(
        { error: "Link browser session cookies before enabling auto warmup" },
        { status: 400 }
      );
    }

    await prisma.connectedAccount.update({
      where: { id },
      data: { autoWarmup: parsed.data.autoWarmup },
    });

    return NextResponse.json({ success: true, autoWarmup: parsed.data.autoWarmup });
  } catch (err) {
    console.error("[auto-warmup] PATCH error:", err);
    return NextResponse.json({ error: "Failed to update" }, { status: 500 });
  }
}
