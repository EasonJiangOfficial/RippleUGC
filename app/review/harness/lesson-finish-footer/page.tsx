"use client";

import { notFound } from "next/navigation";
import { LessonFinishFooter } from "@/components/community/MemberCourseView";
import { LESSON_FINISH_FOOTER_FIXTURES } from "@/e2e/visual/fixtures/lesson-finish-footer";

/**
 * Visual-verification harness — the lesson Finish footer in every state a
 * member can be stuck in, including the write-failed states added alongside the
 * retry affordance.
 *
 * This renders the REAL exported `LessonFinishFooter`, not a copy: the footer is
 * fully props-in / callback-out, so there is nothing to stub and nothing to
 * drift. Each fixture sits inside the same `rounded-2xl surface-card` the real
 * LessonPlayer wraps it in, because the footer's negative margins and top border
 * are relative to that card.
 *
 * See `e2e/visual/README.md`. Gated out of production builds — see the
 * popular-creator-panel harness page for the full rationale.
 */
export default function LessonFinishFooterHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="mx-auto max-w-2xl space-y-8 p-6">
      <h1 className="text-lg font-semibold text-themed">
        Harness: lesson Finish footer — gate, unlock, and every write-failure state
      </h1>

      {LESSON_FINISH_FOOTER_FIXTURES.map((f) => (
        <section key={f.label} className="space-y-2">
          <h2 className="text-xs uppercase tracking-wider text-themed/50">{f.label}</h2>
          <div className="rounded-2xl surface-card p-4 sm:p-6">
            <p className="text-sm text-themed-muted">
              …lesson body sits here (video, PDF, text) …
            </p>
            <LessonFinishFooter
              canFinish={f.canFinish}
              finishing={f.finishing}
              finishError={f.finishError}
              onFinish={() => {}}
              pingError={f.pingError}
              savedStillLocked={f.savedStillLocked}
              retrying={f.retrying}
              canRetry={f.canRetry}
              onRetry={() => {}}
            />
          </div>
        </section>
      ))}
    </div>
  );
}
