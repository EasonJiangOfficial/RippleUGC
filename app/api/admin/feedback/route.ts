/**
 * GET /api/admin/feedback — List all user feedback (paginated)
 * PATCH /api/admin/feedback — Update feedback status/adminNote
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/admin-auth";

export async function GET(req: NextRequest) {
  const { error: authError } = await requireAdmin();
  if (authError) return authError;

  const { searchParams } = new URL(req.url);
  const status = searchParams.get("status") || undefined;
  const page = Math.max(1, Number(searchParams.get("page") ?? 1));
  const limit = Math.min(50, Math.max(1, Number(searchParams.get("limit") ?? 20)));
  const skip = (page - 1) * limit;

  const where = status ? { status: status as "OPEN" | "ACKNOWLEDGED" | "RESOLVED" | "DISMISSED" } : {};

  const [feedbacks, total, summary] = await Promise.all([
    prisma.feedback.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
      select: {
        id: true,
        userId: true,
        userEmail: true,
        userName: true,
        category: true,
        message: true,
        pageUrl: true,
        status: true,
        adminNote: true,
        createdAt: true,
      },
    }),
    prisma.feedback.count({ where }),
    Promise.all([
      prisma.feedback.count({ where: { status: "OPEN" } }),
      prisma.feedback.count({ where: { status: "ACKNOWLEDGED" } }),
      prisma.feedback.count({ where: { status: "RESOLVED" } }),
      prisma.feedback.count({ where: { status: "DISMISSED" } }),
    ]).then(([open, acknowledged, resolved, dismissed]) => ({
      open,
      acknowledged,
      resolved,
      dismissed,
      total: open + acknowledged + resolved + dismissed,
    })),
  ]);

  return NextResponse.json({
    feedbacks,
    total,
    page,
    limit,
    summary,
  });
}

const patchSchema = z.object({
  id: z.string().min(1),
  status: z.enum(["OPEN", "ACKNOWLEDGED", "RESOLVED", "DISMISSED"]).optional(),
  adminNote: z.string().max(2000).optional(),
});

export async function PATCH(req: NextRequest) {
  const { error: authError } = await requireAdmin();
  if (authError) return authError;

  let body: z.infer<typeof patchSchema>;
  try {
    body = patchSchema.parse(await req.json());
  } catch (err) {
    const message =
      err instanceof z.ZodError
        ? err.errors.map((e) => e.message).join(", ")
        : "Invalid request body";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const { id, ...data } = body;

  const updated = await prisma.feedback.update({
    where: { id },
    data,
  });

  return NextResponse.json({ data: updated });
}
