"use client";

import { notFound } from "next/navigation";
import {
  LessonCompletedPill,
  LessonFinishButton,
  LessonFinishStatus,
} from "@/components/community/MemberCourseView";
import { LESSON_FINISH_FIXTURES } from "@/e2e/visual/fixtures/lesson-finish-footer";

/**
 * Visual-verification harness — the lesson Finish affordance in every state a
 * member can be stuck in, arranged the way `LessonPlayer` actually renders it
 * (owner 2026-07-26 moved the control up beside the title, out of the sticky
 * bottom footer this route is still named after — see e2e/visual/README.md
 * for why the slug didn't need to change with it):
 *   - `LessonFinishButton` beside a placeholder lesson title — always
 *     rendered while not finished, grayed out with a hover/focus tooltip when
 *     `canFinish` is false.
 *   - `LessonFinishStatus` directly beneath it — the gate reason / write-
 *     failure recovery copy, moved up alongside the button.
 *   - `LessonCompletedPill` in the title row instead, for the finished case.
 *
 * All three are the REAL exported pieces, not a copy: nothing here can drift
 * from LessonPlayer's own markup.
 *
 * Gated out of production builds — see the popular-creator-panel harness page
 * for the full rationale.
 */
export default function LessonFinishFooterHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="mx-auto max-w-2xl space-y-8 p-6">
      <h1 className="text-lg font-semibold text-themed">
        Harness: lesson Finish — beside the title, gate, unlock, and every
        write-failure state
      </h1>

      {LESSON_FINISH_FIXTURES.map((f) => (
        <section key={f.slug} data-testid={`lesson-finish-${f.slug}`} className="space-y-2">
          <h2 className="text-xs uppercase tracking-wider text-themed/50">{f.label}</h2>
          <div className="rounded-2xl surface-card p-4 sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <h3 className="min-w-0 flex-1 text-xl font-semibold text-themed">
                Ripple Setup Guide
              </h3>
              {f.finished ? (
                <LessonCompletedPill />
              ) : (
                <LessonFinishButton
                  canFinish={f.canFinish}
                  finishing={f.finishing}
                  onFinish={() => {}}
                />
              )}
            </div>
            {!f.finished && (
              <LessonFinishStatus
                canFinish={f.canFinish}
                finishError={f.finishError}
                pingError={f.pingError}
                savedStillLocked={f.savedStillLocked}
                retrying={f.retrying}
                canRetry={f.canRetry}
                onRetry={() => {}}
              />
            )}
          </div>
        </section>
      ))}
    </div>
  );
}
