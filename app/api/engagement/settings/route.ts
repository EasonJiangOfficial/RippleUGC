/**
 * GET   /api/engagement/settings — Get user engagement preferences
 * PATCH /api/engagement/settings — Update user engagement preferences
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireExtensionAuth } from "@/lib/extension-auth";
import { prisma } from "@/lib/prisma";

interface EngagementSettings {
  sessionDuration: number;
  intensity: "low" | "medium" | "high";
  instagramEnabled: boolean;
  tiktokEnabled: boolean;
}

const DEFAULT_SETTINGS: EngagementSettings = {
  sessionDuration: 5,
  intensity: "medium",
  instagramEnabled: true,
  tiktokEnabled: true,
};

const updateSettingsSchema = z.object({
  sessionDuration: z.number().int().min(1).max(30).optional(),
  intensity: z.enum(["low", "medium", "high"]).optional(),
  instagramEnabled: z.boolean().optional(),
  tiktokEnabled: z.boolean().optional(),
});

// ─── GET ─────────────────────────────────────────────────────────────────────

export async function GET(req: NextRequest) {
  try {
    const auth = await requireExtensionAuth(req);
    if (auth.error) return auth.error;

    const user = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: { engagementSettings: true },
    });

    const settings: EngagementSettings = {
      ...DEFAULT_SETTINGS,
      ...(user?.engagementSettings as Partial<EngagementSettings> | null),
    };

    return NextResponse.json({ settings });
  } catch (err: unknown) {
    console.error("[engagement/settings] GET error:", err);
    return NextResponse.json(
      { error: "Failed to fetch settings" },
      { status: 500 }
    );
  }
}

// ─── PATCH ───────────────────────────────────────────────────────────────────

export async function PATCH(req: NextRequest) {
  try {
    const auth = await requireExtensionAuth(req);
    if (auth.error) return auth.error;

    const body = await req.json();
    const parsed = updateSettingsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const user = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: { engagementSettings: true },
    });

    const current: EngagementSettings = {
      ...DEFAULT_SETTINGS,
      ...(user?.engagementSettings as Partial<EngagementSettings> | null),
    };

    const updated: EngagementSettings = {
      ...current,
      ...parsed.data,
    };

    await prisma.user.update({
      where: { id: auth.userId },
      data: { engagementSettings: JSON.parse(JSON.stringify(updated)) },
    });

    return NextResponse.json({ settings: updated });
  } catch (err: unknown) {
    console.error("[engagement/settings] PATCH error:", err);
    return NextResponse.json(
      { error: "Failed to update settings" },
      { status: 500 }
    );
  }
}
