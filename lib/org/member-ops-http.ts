/**
 * SHARED request handling for the leader "member ops" routes — per-member
 * personal INFO (phone / weekly meeting / portfolio link) and per-member
 * TO-DOS — so the brand (`/api/brand/creators/[id]/…`) and community
 * (`/api/community/creators/[id]/…`) route files stay THIN siblings that
 * differ ONLY in how they authorize (`requireBrandSession` vs
 * `requireCommunityLeader`).
 *
 * Precedent: lib/team/invite-link-http.ts does exactly this for the shareable
 * staff-invite links. The alternative — two near-verbatim route forks — is the
 * parity drift this whole surface exists to remove: the next fix lands on one
 * side only and the two leader pages silently diverge again.
 *
 * SCOPE, NOT PRIVILEGE. Nothing here authorizes anything. The `orgId` is
 * ALWAYS resolved server-side by the CALLING route from its own session guard
 * and passed in — a client can never supply it — and every read/write below is
 * filtered by that id, so a leader of org A can never touch org B's rows. The
 * only thing `orgKind` changes is the NOUN in the 404 copy ("this brand" /
 * "this community"); it never widens or narrows what is readable.
 *
 * BOTH lenses hit the SAME tables: BrandMembership (info columns) and
 * CreatorTodo are keyed by `brandId` = the ORG id, whatever its orgType.
 */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { resolveMemberPortfolioUrl } from "@/lib/community/creator-info";
import { getCreatorTodosForLeader } from "@/lib/community/creator-todos";
import { httpUrlSchema } from "@/lib/portfolio/schema";
import { requireTodosAndWeeklyGoalsEnabled } from "@/lib/org/todos-weekly-goals-guard";

/** Which leader lens is calling. Selects the 404 noun and NOTHING else. */
export type MemberOpsOrgKind = "brand" | "community";

/**
 * One scoped request: the acting org (resolved from the caller's OWN session
 * guard, never from the request) plus the member the route is addressing.
 */
export interface MemberOpsScope {
  orgKind: MemberOpsOrgKind;
  /** Server-resolved org id. NEVER a client-supplied value. */
  orgId: string;
  /** The `[id]` route param — the member being read/written. */
  memberId: string;
}

const ORG_NOUN: Record<MemberOpsOrgKind, string> = {
  brand: "brand",
  community: "community",
};

/**
 * Membership gate shared by every handler below: `[id]` must be a CURRENT
 * member of the acting org. Returns a 404 (never a 403) so a non-member id
 * leaks no existence signal. Returns null when the caller may proceed.
 */
export async function requireOrgMember(
  scope: MemberOpsScope,
): Promise<NextResponse | null> {
  const m = await prisma.brandMembership.findUnique({
    where: { brandId_creatorId: { brandId: scope.orgId, creatorId: scope.memberId } },
    select: { id: true },
  });
  if (m) return null;
  return NextResponse.json(
    { error: `Not a member of this ${ORG_NOUN[scope.orgKind]}` },
    { status: 404 },
  );
}

// ─── Personal info ───────────────────────────────────────────────────────────

/** GET — stored info + the member's email + an auto-resolved portfolio URL. */
export async function handleGetMemberInfo(
  scope: MemberOpsScope,
): Promise<NextResponse> {
  const denied = await requireOrgMember(scope);
  if (denied) return denied;

  const [membership, member] = await Promise.all([
    prisma.brandMembership.findUnique({
      where: { brandId_creatorId: { brandId: scope.orgId, creatorId: scope.memberId } },
      select: {
        phone: true,
        meetingDayOfWeek: true,
        meetingTime: true,
        portfolioUrl: true,
        personalBrand: true,
      },
    }),
    prisma.user.findUnique({ where: { id: scope.memberId }, select: { email: true } }),
  ]);

  const suggestedPortfolioUrl = await resolveMemberPortfolioUrl({
    id: scope.memberId,
    email: member?.email ?? null,
  });

  return NextResponse.json({
    info: {
      phone: membership?.phone ?? null,
      meetingDayOfWeek: membership?.meetingDayOfWeek ?? null,
      meetingTime: membership?.meetingTime ?? null,
      portfolioUrl: membership?.portfolioUrl ?? null,
      personalBrand: membership?.personalBrand ?? null,
    },
    email: member?.email ?? null,
    suggestedPortfolioUrl,
  });
}

// 24-hour wall-clock "HH:MM".
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
// Map "" → null (cleared field) but leave undefined as undefined (omitted →
// not updated), so this is a true partial PATCH.
const blankToNull = (v: unknown) => (v === "" ? null : v);

/**
 * Characters that must never reach a stored free-text field a DIFFERENT user
 * later reads: C0/C1 control codes (including newlines, which a one-line brand
 * name has no use for), the bidi embedding/override/isolate marks
 * (U+200E/U+200F, U+202A-U+202E, U+2066-U+2069) and the zero-width joiners.
 *
 * React escapes markup on render, so `<script>` is a non-problem here. The
 * bidi marks are the real one: they are INVISIBLE and they reorder the text
 * around them, so a member could otherwise set a "personal brand" that renders
 * in a leader's roster as something other than what is stored.
 */
const UNSAFE_TEXT_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

/**
 * Clean a free-text field: strip the unsafe characters (to a SPACE, so
 * "Acme\nStudios" stays two words), collapse the resulting whitespace, trim,
 * and map an emptied value to null. Length is NOT clamped here on purpose —
 * the zod `.max()` after this rejects an over-long value with a 400 rather
 * than silently storing a truncated brand name.
 */
const cleanFreeText = (v: unknown) =>
  typeof v === "string"
    ? blankToNull(v.replace(UNSAFE_TEXT_CHARS, " ").replace(/\s+/g, " ").trim())
    : v;

/**
 * The info PATCH body. Deliberately does NOT accept `discordDigestEnabled`:
 * the digest toggle moved to the Alerts page's per-creator list (owner
 * decision 2026-07-16) and every remaining writer goes through the dedicated
 * `/api/{brand,community}/creators/[id]/digest` endpoint. Carrying the dead
 * mutation here would give the same column two write paths on two surfaces —
 * zod strips unknown keys, so a stale client that still sends it gets a
 * harmless no-op rather than an error.
 */
const infoPatchSchema = z.object({
  phone: z.preprocess(
    blankToNull,
    z.string().trim().max(40).nullable().optional(),
  ),
  meetingDayOfWeek: z.preprocess(
    blankToNull,
    z.coerce.number().int().min(0).max(6).nullable().optional(),
  ),
  meetingTime: z.preprocess(
    blankToNull,
    z.string().regex(HHMM, "Meeting time must be HH:MM (24-hour)").nullable().optional(),
  ),
  // Hardened http(s)-only schema (same one the roadmap-fields URL type and
  // the portfolio-maker form use) — a bare z.string().url() accepts
  // `javascript:`/`data:`/`file:` schemes into this SAME BrandMembership
  // column, which read surfaces could later render as a plain href.
  portfolioUrl: z.preprocess(
    blankToNull,
    httpUrlSchema().nullable().optional(),
  ),
  // Free text (the creator's brand/handle as the leader knows it). Cleaned
  // first, then BOUNDED: 200 characters is the same ceiling the tracker's
  // milestone field uses, and over-long input is REJECTED with a 400 rather
  // than truncated, so a leader is never shown a brand name the database
  // quietly cut in half.
  personalBrand: z.preprocess(
    cleanFreeText,
    z
      .string()
      .max(200, "Personal brand must be 200 characters or fewer")
      .nullable()
      .optional(),
  ),
});

/** PATCH — partial update of the leader-maintained info columns. */
export async function handlePatchMemberInfo(
  req: NextRequest,
  scope: MemberOpsScope,
): Promise<NextResponse> {
  const denied = await requireOrgMember(scope);
  if (denied) return denied;

  const parsed = infoPatchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Only update fields actually present in the body (undefined = untouched).
  const data: {
    phone?: string | null;
    meetingDayOfWeek?: number | null;
    meetingTime?: string | null;
    portfolioUrl?: string | null;
    personalBrand?: string | null;
  } = {};
  if (parsed.data.phone !== undefined) data.phone = parsed.data.phone;
  if (parsed.data.meetingDayOfWeek !== undefined)
    data.meetingDayOfWeek = parsed.data.meetingDayOfWeek;
  if (parsed.data.meetingTime !== undefined) data.meetingTime = parsed.data.meetingTime;
  if (parsed.data.portfolioUrl !== undefined) data.portfolioUrl = parsed.data.portfolioUrl;
  if (parsed.data.personalBrand !== undefined)
    data.personalBrand = parsed.data.personalBrand;

  await prisma.brandMembership.update({
    where: { brandId_creatorId: { brandId: scope.orgId, creatorId: scope.memberId } },
    data,
  });

  return NextResponse.json({ ok: true });
}

// ─── Personal to-dos ─────────────────────────────────────────────────────────

/**
 * ORG-WIDE To-Dos + Weekly Goals MASTER toggle gate (owner, 2026-08-09:
 * "you should be able to disable it for everyone in settings"). Every to-do
 * handler below runs it, so BOTH leader lenses are covered by ONE call site
 * each and the brand/community routes cannot drift.
 *
 * Ordered AFTER the membership gate wherever both apply, exactly like
 * lib/community/opportunities/guard.ts orders its flag check: a caller who is
 * not entitled to the member must never learn the org's feature-flag state.
 * The two handlers that carry no membership gate (`handleUpdateMemberTodo` /
 * `handleDeleteMemberTodo`) are already row-scoped by `orgId + memberId`, and
 * the org id they check is the caller's OWN resolved org — never a
 * client-supplied one — so reading the flag there reveals only the caller's own
 * settings.
 *
 * Weekly goals are gated identically in the four leader weekly-goal ROUTE files
 * (they have no shared handler module of their own); this is the same guard.
 */
async function denyIfTodosAndWeeklyGoalsDisabled(
  scope: MemberOpsScope,
): Promise<NextResponse | null> {
  return requireTodosAndWeeklyGoalsEnabled(scope.orgId);
}

/** GET — that member's to-dos in THIS org. */
export async function handleListMemberTodos(
  scope: MemberOpsScope,
): Promise<NextResponse> {
  const denied = await requireOrgMember(scope);
  if (denied) return denied;
  const disabled = await denyIfTodosAndWeeklyGoalsDisabled(scope);
  if (disabled) return disabled;
  const todos = await getCreatorTodosForLeader(scope.orgId, scope.memberId);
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

const todoCreateSchema = z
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

/** POST — assign a new to-do to the member, appended after their current ones. */
export async function handleCreateMemberTodo(
  req: NextRequest,
  scope: MemberOpsScope,
): Promise<NextResponse> {
  const denied = await requireOrgMember(scope);
  if (denied) return denied;
  const disabled = await denyIfTodosAndWeeklyGoalsDisabled(scope);
  if (disabled) return disabled;

  const parsed = todoCreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Append after the member's current to-dos.
  const last = await prisma.creatorTodo.findFirst({
    where: { brandId: scope.orgId, creatorId: scope.memberId },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });

  const todo = await prisma.creatorTodo.create({
    data: {
      brandId: scope.orgId,
      creatorId: scope.memberId,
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

// z.coerce.date() coerces null → the 1970 epoch; map null/"" → undefined so a
// null dueDate is rejected rather than silently moving the deadline to 1970.
const todoPatchSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).optional().nullable(),
    startDate: z.coerce.date().optional().nullable(),
    dueDate: z
      .preprocess((v) => (v === null || v === "" ? undefined : v), z.coerce.date())
      .optional(),
    // Leader check-off (same product as weekly goals): the coach can mark
    // the member's to-do done/undone. Toggle — completedAt is nullable.
    completed: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "No fields to update" });

/** One to-do addressed within a scope: `[id]/todos/[todoId]`. */
export interface MemberTodoScope extends MemberOpsScope {
  todoId: string;
}

/** PATCH — edit one of the member's to-dos in THIS org. */
export async function handleUpdateMemberTodo(
  req: NextRequest,
  scope: MemberTodoScope,
): Promise<NextResponse> {
  const disabled = await denyIfTodosAndWeeklyGoalsDisabled(scope);
  if (disabled) return disabled;

  const parsed = todoPatchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid input" },
      { status: 400 },
    );
  }

  // Load the existing row (ownership-scoped) so we can validate the merged
  // window. The `brandId` filter is what makes another org's row invisible —
  // it 404s exactly like a row that does not exist.
  const existing = await prisma.creatorTodo.findFirst({
    where: { id: scope.todoId, brandId: scope.orgId, creatorId: scope.memberId },
    select: { startDate: true, dueDate: true },
  });
  if (!existing) {
    return NextResponse.json({ error: "To-do not found" }, { status: 404 });
  }

  const nextStart =
    parsed.data.startDate === undefined ? existing.startDate : parsed.data.startDate;
  const nextDue = parsed.data.dueDate ?? existing.dueDate;
  if (nextStart && nextStart.getTime() > nextDue.getTime()) {
    return NextResponse.json(
      { error: "Start date must be on or before the due date" },
      { status: 400 },
    );
  }

  // Moving the deadline re-opens the reminder bookkeeping so the member gets
  // due/overdue nudges for the NEW date (the worker keys reminders by dueDay, so
  // clearing these stamps + the new dueDay together re-fire cleanly).
  const dueDateChanged =
    parsed.data.dueDate !== undefined &&
    parsed.data.dueDate.getTime() !== existing.dueDate.getTime();

  await prisma.creatorTodo.update({
    where: { id: scope.todoId },
    data: {
      ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
      ...(parsed.data.description !== undefined
        ? { description: parsed.data.description?.trim() || null }
        : {}),
      ...(parsed.data.startDate !== undefined ? { startDate: parsed.data.startDate } : {}),
      ...(parsed.data.dueDate !== undefined ? { dueDate: parsed.data.dueDate } : {}),
      ...(parsed.data.completed !== undefined
        ? { completedAt: parsed.data.completed ? new Date() : null }
        : {}),
      ...(dueDateChanged ? { dueReminderSentAt: null, overdueSentAt: null } : {}),
    },
  });
  return NextResponse.json({ ok: true });
}

/** DELETE — remove one of the member's to-dos in THIS org. */
export async function handleDeleteMemberTodo(
  scope: MemberTodoScope,
): Promise<NextResponse> {
  const disabled = await denyIfTodosAndWeeklyGoalsDisabled(scope);
  if (disabled) return disabled;

  const res = await prisma.creatorTodo.deleteMany({
    where: { id: scope.todoId, brandId: scope.orgId, creatorId: scope.memberId },
  });
  if (res.count === 0) {
    return NextResponse.json({ error: "To-do not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}
