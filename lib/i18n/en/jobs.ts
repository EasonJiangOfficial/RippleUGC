/**
 * ENGLISH — the `jobs` namespace: a job the editor already holds. The brief,
 * the source clips, the countdown, delivery, and the late-delivery choice.
 *
 * OWNED BY GROUP 2 of the editor-translation split. Files in this namespace:
 *   components/editing/PostEditRequestPanel.tsx    (~47 strings)
 *   components/editing/EditingJobsList.tsx         (~36)
 *   components/editor/EditorClipAssets.tsx         (~30)
 *   components/editing/EditorJobsView.tsx          (~24)
 *   components/editor/EditorJobAlertCard.tsx       (~12)
 *   components/editor/JobCountdown.tsx             (~10)
 *   components/editing/LateChoiceCard.tsx          (~9)
 *   app/editor/jobs/page.tsx                       (0)
 *
 * ⚠️ THREE OF THESE ARE SHARED WITH THE CREATOR SIDE. See the group notes in
 * the phase-1 report before editing: PostEditRequestPanel and EditorClipAssets
 * are mounted from creator surfaces, and EditingJobsList is mounted from BOTH.
 *
 * ⛔ NEVER TRANSLATE: Ripple, Discord, Drive, Instagram, TikTok, YouTube, any
 * `data-testid` value, and any string asserted verbatim by
 * components/editing/__tests__/*.
 *
 * Phase 2 fills this. A flat Record<string, string>.
 */
import type { Namespace } from "../catalogue";

export const jobs = {} satisfies Namespace;
