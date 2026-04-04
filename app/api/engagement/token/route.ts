/**
 * POST /api/engagement/token — Generate a new extension API key for the authenticated user
 */
import { NextResponse } from "next/server";
import crypto from "crypto";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";

export async function POST() {
  try {
    const { userId, error } = await requireSession();
    if (error) return error;

    // Verify Pro plan
    const user = await prisma.user.findUnique({
      where: { id: userId! },
      select: { plan: true },
    });

    if (!user || user.plan !== "PRO") {
      return NextResponse.json(
        { error: "Engagement bot requires Pro plan" },
        { status: 403 }
      );
    }

    const apiKey = crypto.randomBytes(32).toString("hex");

    await prisma.user.update({
      where: { id: userId! },
      data: { extensionApiKey: apiKey },
    });

    return NextResponse.json({ apiKey });
  } catch (err: unknown) {
    console.error("[engagement/token] POST error:", err);
    return NextResponse.json(
      { error: "Failed to generate API key" },
      { status: 500 }
    );
  }
}
