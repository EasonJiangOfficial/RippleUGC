# PRD — Community Courses + Client Roadmap

**Status:** Draft v1 (pending Codex hardening pass + owner review)
**Owner:** Eason
**Date:** 2026-06-19

A course/LMS module and a guided client roadmap on the **Community** side of
RippleUGC. A community leader builds course content (modules + video lessons) and
a single onboarding roadmap; each member sees the course library and their own
personalized, deadline-driven checklist when they click through to the community.

---

## 1. Locked decisions (from owner)

| # | Decision | Choice |
|---|----------|--------|
| 1 | Roadmap scope | **One shared roadmap** for the whole community (no per-creator editing in v1) |
| 2 | Due-date basis | **Relative to each creator's join date** (`BrandMembership.joinedAt`); day 1 = the day they join |
| 3 | Course ↔ roadmap | **Linked** — a roadmap step is either "watch Lesson X" (auto-checks when watched) or a generic to-do |
| 4 | Notifications | **Due-day reminder + overdue alert.** Member emailed when a step comes due and again if missed; leader emailed on each completion + when a member goes overdue |

### Assumed defaults (override if wrong)
- **Video storage:** existing **Supabase Storage** (private bucket, signed playback URLs) — same as UGC videos. No new provider.
- **Course structure:** `Course → Module → Lesson` (lesson = 1 video + title + rich description + optional resource links).
- **Access:** course + roadmap visible to **all members** of that community (membership = `BrandMembership`). Not plan-gated within the community.
- **Release:** all modules available immediately; the **roadmap provides the pacing**, not drip-release.
- **One course per community** in v1 (the community's "program"); model allows many for later.

---

## 2. Goals / non-goals

**Goals**
- Leader can author a course: ordered modules, each with ordered video lessons (upload + title + description + resources).
- Leader can build ONE roadmap: ordered steps, each with a due **day offset** (e.g. day 1, day 8 = "week 2"), each either a linked lesson or a generic to-do.
- Member sees, on click-through to the community: the course library + their personal roadmap with computed due dates and check-off state.
- Lesson-linked steps auto-complete when the member finishes the video; to-do steps are checked off manually.
- Email: member due-day reminder + overdue nudge; leader completion + overdue alerts.

**Non-goals (v1)**
- Per-creator custom roadmaps, drip-release scheduling, quizzes/assessments, certificates, discussion/comments, paid course purchases, mobile push. (All future.)

---

## 3. Data model (Prisma)

New models, all scoped to the community org (`brandId` → `User` with orgType=COMMUNITY).

```prisma
model Course {
  id        String         @id @default(cuid())
  brandId   String         // the COMMUNITY org (User.id, role=BRAND orgType=COMMUNITY)
  title     String
  summary   String?
  published Boolean        @default(false)
  modules   CourseModule[]
  createdAt DateTime       @default(now())
  updatedAt DateTime       @updatedAt
  @@index([brandId])
}

model CourseModule {
  id        String   @id @default(cuid())
  courseId  String
  title     String
  summary   String?
  sortOrder Int      @default(0)
  lessons   Lesson[]
  course    Course   @relation(fields: [courseId], references: [id], onDelete: Cascade)
  @@index([courseId])
}

model Lesson {
  id            String   @id @default(cuid())
  moduleId      String
  title         String
  description   String?            // rich text / markdown
  // Supabase Storage object path (private). Playback via short-lived signed URL.
  videoPath     String?
  durationSec   Int?
  resources     Json?              // [{label, url}] external links / downloads
  sortOrder     Int      @default(0)
  module        CourseModule @relation(fields: [moduleId], references: [id], onDelete: Cascade)
  progress      LessonProgress[]
  roadmapSteps  RoadmapStep[]      // steps that point at this lesson
  @@index([moduleId])
}

// Per-member watch state — drives "watched" + auto-checks linked roadmap steps.
model LessonProgress {
  id           String   @id @default(cuid())
  lessonId     String
  userId       String             // the member (creator)
  watchedAt    DateTime?          // set when completion threshold reached
  lastPositionSec Int   @default(0)
  lesson       Lesson   @relation(fields: [lessonId], references: [id], onDelete: Cascade)
  @@unique([lessonId, userId])
  @@index([userId])
}

// ONE roadmap per community (v1). Kept as a model for future multi-roadmap.
model Roadmap {
  id        String        @id @default(cuid())
  brandId   String        @unique   // one per community in v1
  title     String        @default("Getting started")
  published Boolean       @default(false)
  steps     RoadmapStep[]
  createdAt DateTime      @default(now())
}

enum RoadmapStepKind { LESSON TODO }

model RoadmapStep {
  id           String          @id @default(cuid())
  roadmapId    String
  kind         RoadmapStepKind
  title        String
  description  String?
  // Days from the member's join date this is DUE (0 = day 1/join day, 7 = day 8 = "week 2").
  dueDayOffset Int             @default(0)
  sortOrder    Int             @default(0)
  lessonId     String?         // set when kind = LESSON
  lesson       Lesson?         @relation(fields: [lessonId], references: [id], onDelete: SetNull)
  roadmap      Roadmap         @relation(fields: [roadmapId], references: [id], onDelete: Cascade)
  progress     RoadmapStepProgress[]
  @@index([roadmapId])
}

// Per-member per-step state. Due date is DERIVED (join + offset), not stored,
// EXCEPT we persist notification bookkeeping so the cron doesn't double-send.
model RoadmapStepProgress {
  id            String   @id @default(cuid())
  stepId        String
  userId        String              // the member (creator)
  completedAt   DateTime?
  dueReminderSentAt DateTime?       // due-day reminder bookkeeping
  overdueSentAt DateTime?           // overdue nudge bookkeeping
  step          RoadmapStep @relation(fields: [stepId], references: [id], onDelete: Cascade)
  @@unique([stepId, userId])
  @@index([userId])
}
```

**Membership + anchor:** members are existing `BrandMembership` rows
(`creatorId` ↔ `brandId`). The relative due date for a step =
`membership.joinedAt + dueDayOffset days` (end-of-local-day). If `joinedAt` is
null on legacy rows, fall back to `BrandMembership.createdAt`.

---

## 4. Video upload + playback

Reuse the existing UGC pattern end-to-end (one storage provider — see patterns rule):
- **Upload:** leader-only `POST /api/community/courses/lessons/[id]/upload-url` → signed Supabase **upload** URL (mirrors `app/api/videos/presign` / `portfolio/upload-url`). Client PUTs the file directly; on success patches the lesson with `videoPath` + `durationSec`.
- **Playback:** `GET /api/community/lessons/[id]/play` → membership-checked, returns a short-lived signed **download/stream** URL (`createSignedDownloadUrl`). Never expose the raw path.
- **Watch tracking:** client posts progress (`lastPositionSec`) periodically + a completion ping at ≥90% → sets `LessonProgress.watchedAt`, which **auto-completes** any `RoadmapStep(kind=LESSON, lessonId=…)` for that user (sets `RoadmapStepProgress.completedAt`) and fires the leader "completed" email.

---

## 5. APIs

**Leader (community owner, authoring) — all guarded to the org owner:**
- `…/api/community/courses` GET/POST (list/create course)
- `…/courses/[id]` PATCH/DELETE; `…/modules` POST, `…/modules/[id]` PATCH/DELETE/reorder
- `…/lessons` POST, `…/lessons/[id]` PATCH/DELETE/reorder, `…/lessons/[id]/upload-url` POST
- `…/api/community/roadmap` GET/PUT (the single roadmap), `…/roadmap/steps` POST, `…/steps/[id]` PATCH/DELETE/reorder
- `…/api/community/roadmap/progress` GET — leader's progress dashboard (all members × steps, with on-track / due / overdue / done)

**Member (creator clicking through):**
- `GET /api/community/[communityId]/course` — published course tree (membership-checked)
- `GET /api/community/[communityId]/roadmap` — steps + the member's computed due dates + completion state
- `POST /api/community/lessons/[id]/progress` — watch position + completion
- `POST /api/community/roadmap/steps/[id]/check` — manual check/uncheck (TODO steps only; lesson steps auto-check)

All member routes resolve the acting member and verify a live `BrandMembership` to that community (reuse the community auth/impersonation guards already in `app/community-view`).

---

## 6. Notifications (worker cron + outbox)

New worker job `worker/roadmap-reminder-emails.ts` (mirrors `post-milestone-emails.ts`), run on a daily schedule (and safe to run hourly — bookkeeping fields make it idempotent). For each published roadmap × each member:
- Compute each step's due date = `joinedAt + dueDayOffset`.
- **Due-day reminder (member):** if `dueDate` is today, not completed, and `dueReminderSentAt` null → enqueue member email "X is due today" → stamp `dueReminderSentAt`.
- **Overdue nudge (member):** if `dueDate < today`, not completed, and `overdueSentAt` null → enqueue member "X is overdue" → stamp `overdueSentAt`. (One nudge in v1; a recurring cadence is a future toggle.)
- **Overdue alert (leader):** same overdue condition → enqueue ONE digest email to the community owner listing who's overdue on what (batch per community per run to avoid spam).
- **Completion alert (leader):** fired inline at completion time (manual check or auto-watch), not from cron — "<member> completed <step>." Optionally batched into a daily digest (owner pref, future).

All sends go through the existing **email outbox** (`lib/email/outbox.ts` + `worker/email-outbox.ts`) for durability/retry. Respect `ADMIN_ALERT_EMAILS`? No — these are community-leader emails (the leader's own address), unrelated to ops alerts.

**Templates:** add to `lib/email/` (e.g. `roadmap.ts`) — member due/overdue + leader completion/overdue, styled like existing creator emails.

---

## 7. UX

**Leader (Community dashboard — new tabs under `app/community`):**
- **Course builder:** modules list (drag-reorder), lessons within (upload video, title, description, resources). Publish toggle.
- **Roadmap builder:** ordered steps; per step pick kind (Lesson → choose from course / To-do), title, description, and a **due control** ("Due day ___" with a helper showing "= Week N, Day M"). Publish toggle.
- **Progress dashboard:** matrix of members × steps with on-track / due-soon / overdue / done; per-member drilldown.

**Member (on click-through to the community — `app/community-view/[communityId]` + sidebar):**
- Sidebar gains **"Course"** and **"Roadmap"** items (only when the community has published one).
- **Roadmap page:** vertical checklist grouped by week (derived from `dueDayOffset`), each step showing its due date (relative to their join), check state, and — for lesson steps — a "Watch" link that opens the lesson. Overdue steps flagged.
- **Course page:** module accordion → lesson list → lesson player (signed URL) with description + resources; completion auto-updates the roadmap.

---

## 8. Edge cases / decisions to validate (for Codex pass)
- Member joins AFTER steps exist → due dates compute from their own `joinedAt`; no backfill of past reminders (cron only acts from "today" forward; stamp historical `overdueSentAt` on first sight to avoid a blast? — **flag for Codex**).
- Leader edits a step's `dueDayOffset` after members started → due dates shift; reminder bookkeeping should reset only the relevant flags. **Flag.**
- Unpublished roadmap/course → never visible to members, never emails.
- Member leaves the community (membership ended) → exclude from cron + hide content.
- Deleting a lesson referenced by a step → `SetNull` leaves an orphan lesson-step; UI should warn / convert to to-do. **Flag.**
- Video upload size/length caps + allowed types (reuse UGC limits).
- Timezone: due "today" computed in the member's tz (we already store tz offset for the planner) — confirm source. **Flag.**
- Idempotency of completion email (auto-watch + manual both firing). Use `completedAt` transition as the single trigger.

---

## 9. Phasing
1. **Schema + course CRUD + video upload/playback** (leader authoring + member viewing, no roadmap).
2. **Roadmap CRUD + member checklist + auto-check-on-watch** (no emails).
3. **Notifications** (cron + outbox + templates) + leader progress dashboard.
4. Polish: editorial styling, empty states, reorder DnD, analytics.

---

## 10. Open questions for the owner
1. **Auto-check threshold:** mark a lesson "watched" at ≥90% played, or require an explicit "Mark complete" button (or both)?
2. **Overdue cadence:** one overdue nudge, or keep nudging (e.g. every 2 days until done)?
3. **Leader completion emails:** every completion immediately, or a once-daily digest (could get noisy with many members)?
4. **Course scope:** one program per community is fine for v1, yes?
5. **Roadmap "weeks":** purely derived from day offsets (day 0–6 = Week 1, 7–13 = Week 2…), or do you want to label/group weeks explicitly?
```
