/**
 * GET /api/engagement/me — Get user info for the Chrome extension
 */
import { NextRequest, NextResponse } from "next/server";
import { requireExtensionAuth } from "@/lib/extension-auth";

export async function GET(req: NextRequest) {
  try {
    const auth = await requireExtensionAuth(req);
    if (auth.error) return auth.error;

    const { user } = auth;

    return NextResponse.json({
      name: user.name,
      email: user.email,
      plan: user.plan,
    });
  } catch (err: unknown) {
    console.error("[engagement/me] GET error:", err);
    return NextResponse.json(
      { error: "Failed to fetch user info" },
      { status: 500 }
    );
  }
}
