import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";

export async function PATCH(req: NextRequest) {
  const { userId, error } = await requireSession();
  if (error) return error;

  // Support setting completed to false (for replaying the tutorial)
  let completed = true;
  try {
    const body = await req.json();
    if (typeof body.completed === "boolean") {
      completed = body.completed;
    }
  } catch {
    // No body or invalid JSON — default to marking as complete
  }

  await prisma.user.update({
    where: { id: userId as string },
    data: { onboardingCompleted: completed },
  });

  return NextResponse.json({ success: true });
}
