/**
 * Personal per-creator to-dos — BRAND leader routes.
 *  - GET  /api/brand/creators/[id]/todos   → that member's to-dos
 *  - POST /api/brand/creators/[id]/todos   → assign a new to-do
 *
 * The exact mirror of /api/community/creators/[id]/todos with the guard
 * swapped to `requireBrandSession` (the same pattern .../weekly-goals already
 * uses). CreatorTodo rows are keyed by `brandId` — the ORG id — so both org
 * kinds read and write the same model, each scoped to their own org.
 *
 * IDOR-safe: requireBrandSession resolves the acting brand server-side, and we
 * verify [id] is a current member of it before reading/writing.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireBrandSession } from "@/lib/brand-auth";
import { getCreatorTodosForLeader } from "@/lib/community/creator-todos";
import { withJsonErrorBoundary } from "@/lib/api/json-boundary";

async function isMember(brandId: string, creatorId: string): Promise<boolean> {
  const m = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId, creatorId } },
    select: { id: true },
  });
  return !!m;
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id } = await params;
  if (!(await isMember(brandId!, id))) {
    return NextResponse.json({ error: "Not a member of this brand" }, { status: 404 });
  }
  const todos = await getCreatorTodosForLeader(brandId!, id);
  return NextResponse.json({ todos });
}

// z.coerce.date() coerces null → the 1970 epoch (a valid Date), so a null/blank
// dueDate would silently become a 1970 "overdue" to-do. Map null/"" → undefined
// so the required dueDate fails validation instead. (startDate null is legitimate
// — it means single-day — so it keeps plain .nullable().)
const requiredDueDate = z.preprocess(
  (v) => (v === null || v === "" ? undefined : v),
  z.coerce.date(),
);

const createSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(2000).optional().nullable(),
    startDate: z.coerce.date().optional().nullable(),
    dueDate: requiredDueDate,
  })
  .refine((d) => !d.startDate || d.startDate.getTime() <= d.dueDate.getTime(), {
    message: "Start date must be on or before the due date",
    path: ["startDate"],
  });

async function postHandler(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { brandId, error } = await requireBrandSession();
  if (error) return error;
  const { id } = await params;
  if (!(await isMember(brandId!, id))) {
    return NextResponse.json({ error: "Not a member of this brand" }, { status: 404 });
  }

  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Append after the member's current to-dos.
  const last = await prisma.creatorTodo.findFirst({
    where: { brandId: brandId!, creatorId: id },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });

  const todo = await prisma.creatorTodo.create({
    data: {
      brandId: brandId!,
      creatorId: id,
      title: parsed.data.title,
      description: parsed.data.description?.trim() || null,
      startDate: parsed.data.startDate ?? null,
      dueDate: parsed.data.dueDate,
      sortOrder: (last?.sortOrder ?? -1) + 1,
    },
    select: { id: true },
  });
  return NextResponse.json({ id: todo.id }, { status: 201 });
}

export const POST = withJsonErrorBoundary("brand/creators/[id]/todos POST", postHandler);
