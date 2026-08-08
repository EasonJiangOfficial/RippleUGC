"use client";

/**
 * components/posts/EditGateNotice.tsx — WHY THIS POST DID NOT GO OUT.
 *
 * Owner, 2026-08-04: an auto-edited post must stop at its scheduled time until
 * the edit is delivered, attached and approved — and once those clear, the
 * creator is asked to pick a new time rather than having a stale post fired at
 * them hours late.
 *
 * ═══ A HOLD MUST BE VISIBLE OR IT IS A DISAPPEARANCE ═══════════════════════
 * That is the whole reason this component exists. The in-app notification
 * (lib/editor/notifications.ts) reaches the creator who is not looking at the
 * post; this reaches the one who IS — the person who opened the row to ask "why
 * didn't this publish?" and would otherwise find a row that says SCHEDULED, a
 * time in the past, and no explanation at all.
 *
 * ═══ IT DERIVES NOTHING. IT RENDERS ONE OBJECT ═════════════════════════════
 * The `surface` prop is `editGateSurface(...)` from `lib/posts/edit-gates.ts`,
 * computed server-side from the same facts the worker and both sweeps act on.
 * The words come from that module too. A component that re-derived "is this
 * post held?" from a status and a date would be a second opinion, and the first
 * time the two disagreed the creator would be reading a UI that contradicts the
 * pipeline.
 *
 * ⛳ SEAM FOR THE PLANNER SLIDE-OUT. `components/posts/PlannerSlideout.tsx` is
 * owned by another live branch, so this lane does not edit it. Rendering the
 * hold there is ONE line — `<EditGateNotice surface={post.editGate} />` — with
 * no other change, because this returns `null` for a post that has nothing to
 * say and needs no state, no fetch and no callback.
 *
 * TONE: amber, the app's established WARNING tone (the same
 * `--color-warning` mix `RequiredPlatformsNudge` and the self-held "Waiting for
 * approval" banner use). Deliberately NOT danger red: nothing has gone wrong —
 * the system is doing exactly what the creator asked for, and a red box would
 * read as a failure they need to fix.
 */
import { AlertTriangle, CalendarClock } from "lucide-react";
import type { EditGateSurface } from "@/lib/posts/edit-gates";

export interface EditGateNoticeProps {
  /**
   * `editGateSurface(post, post.plannedEditRequests)`, as
   * `GET /api/posts/[id]` returns it under `editGate`.
   *
   * `null` / `undefined` means "nothing to say about this post", which is the
   * answer for every post that is not auto-edited AND for every auto-edited
   * post that is simply going to publish on time. Callers render this
   * unconditionally.
   */
  readonly surface?: EditGateSurface | null;
}

export function EditGateNotice({ surface }: EditGateNoticeProps) {
  if (!surface) return null;

  const Icon = surface.needsReschedule ? CalendarClock : AlertTriangle;

  return (
    <div
      data-testid="edit-gate-notice"
      data-edit-gate={surface.gate ?? "NEEDS_RESCHEDULE"}
      className="flex items-start gap-3 rounded-xl border border-[color-mix(in_srgb,var(--color-warning)_30%,transparent)] bg-[color-mix(in_srgb,var(--color-warning)_8%,transparent)] p-4"
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-warning)]" />
      <div className="min-w-0">
        <h3 className="text-body-sm font-semibold text-[var(--color-warning)]">
          {surface.label}
        </h3>
        <p className="mt-1 text-body-sm leading-relaxed text-themed-muted">
          {surface.explanation}
        </p>
      </div>
    </div>
  );
}
