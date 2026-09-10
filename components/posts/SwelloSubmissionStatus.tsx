import type { SwelloSubmissionState } from "@/lib/swello/target-schedule";
import { normalizeConfirmationWarningCodes } from "@/lib/swello/confirmation-warning-codes";

type Target = { label?: string; submissionStatus?: SwelloSubmissionState | null; confirmationWarningCodes?: readonly string[] | null };
const WARNING_COPY: Record<string, string> = {
  posts_too_close: "This account has another post within six hours of this time.",
  outside_posting_window: "This time is outside the 8 AM–2 AM Eastern posting window.",
  drive_url: "The video uses a Google Drive link. A direct video link may load faster.",
  facebook_not_linked: "Facebook cross-posting was requested, but this Instagram account has no linked Facebook page.",
  duplicate_video: "This video is already scheduled or posted on this account.",
};
const COPY: Record<SwelloSubmissionState, { title: string; detail: string }> = {
  PENDING: { title: "Awaiting submission", detail: "Saved in Ripple. Swello has not confirmed receipt." },
  UNCONFIRMED: { title: "Scheduling not confirmed", detail: "The scheduling outcome has not been verified." },
  CONFIRMATION_REQUIRED: { title: "Confirmation required", detail: "Swello requires confirmation before scheduling." },
  REFUSED: { title: "Scheduling refused", detail: "Swello did not accept this schedule." },
  PENDING_CONFIRMATION: { title: "Awaiting confirmation", detail: "The schedule was received, but acceptance has not been verified." },
  ACCEPTED: { title: "Accepted by Swello", detail: "The schedule is accepted. Publication is tracked separately." },
};

/** Mixed/unknown outcomes never inherit a sibling's acceptance. */
export function swelloSubmissionLabel(targets: readonly Target[]): string {
  if (!targets.length || targets.some(target => !target.submissionStatus || !Object.hasOwn(COPY, target.submissionStatus))) return COPY.UNCONFIRMED.title;
  for (const state of ["UNCONFIRMED", "CONFIRMATION_REQUIRED", "REFUSED", "PENDING", "PENDING_CONFIRMATION", "ACCEPTED"] as const) {
    if (targets.some(target => target.submissionStatus === state)) return COPY[state].title;
  }
  return COPY.UNCONFIRMED.title;
}

/** Read-only local journal status. No provider text, identifiers or actions. */
export function SwelloSubmissionStatus({ targets }: { targets: readonly Target[] }) {
  if (!targets.length) return null;
  return (
    <div className="space-y-2" aria-label="Swello submission status">
      <p className="text-xs font-medium text-themed-muted">Scheduling status</p>
      <div className="space-y-2">
        {targets.map((target, index) => {
          const state = target.submissionStatus && Object.hasOwn(COPY, target.submissionStatus) ? target.submissionStatus : "UNCONFIRMED";
          const copy = COPY[state];
          const warnings = state === "CONFIRMATION_REQUIRED" ? normalizeConfirmationWarningCodes(target.confirmationWarningCodes) : null;
          return (
            <div key={index} className="min-w-0 break-words rounded-lg border border-themed bg-[var(--surface-secondary)] px-3 py-2 text-xs">
              <p className="font-medium text-themed">{target.label && <span>{target.label} · </span>}{copy.title}</p>
              <p className="mt-1 text-themed-muted">{copy.detail}</p>
              {warnings && <ul aria-label="Scheduling warnings" className="mt-2 list-disc space-y-1 pl-4 text-themed-muted">{warnings.map(code => <li key={code}>{WARNING_COPY[code]}</li>)}</ul>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
