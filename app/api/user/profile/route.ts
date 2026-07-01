/**
 * PATCH /api/user/profile
 * Update the current user's name.
 */
import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { z } from "zod";

// All fields are optional — the client may PATCH `{ name }`, just the email
// prefs, or any combination. `.refine` rejects an empty body so a bug on the
// client doesn't silently no-op without surfacing.
const updateSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    emailOnPostSuccess: z.boolean().optional(),
    emailOnPostFailure: z.boolean().optional(),
    emailOnPostReminder: z.boolean().optional(),
    emailOnCreatorAlerts: z.boolean().optional(),
    emailOnPerformance: z.boolean().optional(),
    autoLoadTrendingFormats: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.emailOnPostSuccess !== undefined ||
      v.emailOnPostFailure !== undefined ||
      v.emailOnPostReminder !== undefined ||
      v.emailOnCreatorAlerts !== undefined ||
      v.emailOnPerformance !== undefined ||
      v.autoLoadTrendingFormats !== undefined,
    { message: "No fields to update" },
  );

export async function PATCH(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = updateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 }
    );
  }

  // Build a partial update — only the fields actually present in the body
  // are touched, so a name-only PATCH doesn't reset email prefs and vice
  // versa.
  const data: {
    name?: string;
    emailOnPostSuccess?: boolean;
    emailOnPostFailure?: boolean;
    emailOnPostReminder?: boolean;
    emailOnCreatorAlerts?: boolean;
    emailOnPerformance?: boolean;
    autoLoadTrendingFormats?: boolean;
  } = {};
  if (parsed.data.name !== undefined) data.name = parsed.data.name;
  if (parsed.data.emailOnPostSuccess !== undefined)
    data.emailOnPostSuccess = parsed.data.emailOnPostSuccess;
  if (parsed.data.emailOnPostFailure !== undefined)
    data.emailOnPostFailure = parsed.data.emailOnPostFailure;
  if (parsed.data.emailOnPostReminder !== undefined)
    data.emailOnPostReminder = parsed.data.emailOnPostReminder;
  if (parsed.data.emailOnCreatorAlerts !== undefined)
    data.emailOnCreatorAlerts = parsed.data.emailOnCreatorAlerts;
  if (parsed.data.emailOnPerformance !== undefined)
    data.emailOnPerformance = parsed.data.emailOnPerformance;
  if (parsed.data.autoLoadTrendingFormats !== undefined)
    data.autoLoadTrendingFormats = parsed.data.autoLoadTrendingFormats;

  const user = await prisma.user.update({
    where: { id: userId! },
    data,
    select: {
      id: true,
      name: true,
      email: true,
      plan: true,
      emailOnPostSuccess: true,
      emailOnPostFailure: true,
      emailOnPostReminder: true,
      emailOnCreatorAlerts: true,
      emailOnPerformance: true,
      autoLoadTrendingFormats: true,
    },
  });

  return NextResponse.json(user);
}

/**
 * GET /api/user/profile
 * Return current user's profile info.
 */
export async function GET() {
  const { userId, error } = await requireSession();
  if (error) return error;

  const user = await prisma.user.findUnique({
    where: { id: userId! },
    select: {
      id: true,
      name: true,
      email: true,
      image: true,
      plan: true,
      role: true,
      onboardingCompleted: true,
      createdAt: true,
      emailOnPostSuccess: true,
      emailOnPostFailure: true,
      emailOnPostReminder: true,
      emailOnCreatorAlerts: true,
      emailOnPerformance: true,
      autoLoadTrendingFormats: true,
      _count: {
        select: {
          connectedAccounts: true,
          scheduledPosts: true,
          campaigns: true,
        },
      },
    },
  });

  if (!user) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  // For external URLs (Google profile pic), use directly
  // For S3 paths, use the avatar API endpoint which generates signed URLs
  const result = {
    ...user,
    image: user.image
      ? user.image.startsWith("http") ? user.image : `/api/user/avatar?v=${Date.now()}`
      : null,
  };

  return NextResponse.json(result);
}
